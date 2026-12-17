// RAG: heading-aware chunking with overlap, the deterministic embedder, reciprocal rank fusion, pgvector
// search over a real build, hybrid fallback, and citations streamed and stored with each answer.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { ORIGIN, setupApp, sseEvents } from "./helpers.js";
import { chunkDoc, overlappingWindows, sections, words } from "../src/kb/chunker.js";
import { HashEmbedder, toPgVector } from "../src/retrieval/embedder.js";
import { MemoryVectorStore, Retriever, reciprocalRankFusion } from "../src/retrieval/retriever.js";
import { citeSources } from "../src/chat/citations.js";

const cos = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

describe("chunking", () => {
  test("sections() keeps the heading path (## then ###)", () => {
    const s = sections("# Title\n## Fees\nIntro line.\n### EMI\nPay monthly.\n## Schedule\nWeekends.");
    assert.deepEqual(s.map((x) => x.path), [["Fees"], ["Fees", "EMI"], ["Schedule"]]);
  });

  test("long sections split into windows that overlap by about 50 words", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Sentence ${i} ${"word ".repeat(28)}`.trim());
    const windows = overlappingWindows(lines, 200, 50);
    assert.ok(windows.length >= 4);
    for (let i = 1; i < windows.length; i++) {
      const prev = new Set(windows[i - 1]);
      const shared = windows[i].filter((l) => prev.has(l));
      assert.ok(shared.length >= 1, `window ${i} repeats the end of window ${i - 1}`);
      assert.ok(words(shared.join(" ")) >= 30);
    }
    for (const w of windows) assert.ok(words(w.join(" ")) <= 200 + 30);
  });

  test("every window of a long section starts with its heading", () => {
    const long = Array.from({ length: 40 }, (_, i) => `Line ${i} about the refund rules ${"detail ".repeat(15)}`).join("\n");
    const chunks = chunkDoc({ url: "/r", title: "Refunds", type: "page", text: `## Refund rules\n${long}` });
    assert.ok(chunks.length >= 2);
    for (const c of chunks) {
      assert.equal(c.section, "Refund rules");
      assert.ok(c.text.startsWith("Refund rules:"));
    }
  });
});

describe("hash embedder", () => {
  const e = new HashEmbedder();
  test("deterministic, 384-dim, unit length", async () => {
    const [a] = await e.embed(["How much does the course cost?"]);
    const [b] = await e.embed(["How much does the course cost?"]);
    assert.equal(a.length, 384);
    assert.deepEqual(a, b);
    assert.ok(Math.abs(cos(a, a) - 1) < 1e-9);
  });

  test("related texts are closer than unrelated ones", async () => {
    const [q, near, far] = await e.embed(["refund policy for cancelled enrolment", "Refunds: cancel within 7 days of enrolment", "Kubernetes pods and Terraform modules"]);
    assert.ok(cos(q, near) > cos(q, far) + 0.1);
  });

  test("toPgVector writes pgvector's text format", () => {
    assert.equal(toPgVector([0.5, -1, 0]), "[0.500000,-1.000000,0.000000]");
  });
});

describe("reciprocal rank fusion", () => {
  const c = (id) => ({ id, url: `/u${id}` });
  test("a chunk ranked well in both lists beats one ranked first in only one", () => {
    const fused = reciprocalRankFusion([
      { name: "bm25", items: [c(1), c(2), c(3)] },
      { name: "vector", items: [c(4), c(2), c(5)] },
    ]);
    // 2: 1/62 + 1/62 beats 1 and 4 (1/61 each, tie broken by id), then 3 and 5 (1/63).
    assert.deepEqual(fused.map((f) => f.chunk.id), [2, 1, 4, 3, 5]);
    assert.deepEqual(fused[0].ranks, { bm25: 2, vector: 2 });
    assert.ok(Math.abs(fused[0].score - 2 / 62) < 1e-12);
  });

  test("hybrid search over in-memory stores caps chunks per URL", async () => {
    const chunks = [
      { id: 1, url: "/a", title: "A", type: "faq", section: "", text: "refund within seven days" },
      { id: 2, url: "/a", title: "A", type: "faq", section: "", text: "refund after the batch starts" },
      { id: 3, url: "/b", title: "B", type: "page", section: "", text: "transfer to a later batch" },
    ];
    const e = new HashEmbedder();
    const store = new MemoryVectorStore(chunks, await e.embed(chunks.map((x) => x.text)));
    const index = { version: 1, embeddingModel: e.name, search: () => chunks.slice(0, 2) };
    const r = new Retriever({ index, embedder: e, vectorStore: store });
    const out = await r.search("refund", { perUrl: 1, limit: 5 });
    assert.deepEqual(out.map((x) => x.url), ["/a", "/b"]);
    assert.ok(out[0].ranks.bm25 && out[0].ranks.vector);
  });
});

describe("citations", () => {
  const chunks = [
    { id: 1, url: "https://x/fees", title: "Fees", section: "EMI", text: "No-cost EMI over 6 months through partner lenders, approval in minutes" },
    { id: 2, url: "https://x/refund", title: "Refunds", section: "", text: "Full refund within 7 days of the first live class" },
  ];
  test("cites the chunk whose words the answer uses, not the others", () => {
    const out = citeSources("Yes: no-cost EMI over 6 months is available through our partner lenders, approval takes minutes.", chunks);
    assert.deepEqual(out.map((c) => c.id), [1]);
  });
  test("a chunk the answer links to is always cited; no answer, no citations", () => {
    assert.deepEqual(citeSources("See https://x/refund for details.", chunks).map((c) => c.id), [2]);
    assert.deepEqual(citeSources("", chunks), []);
  });
});

describe("pgvector + hybrid retrieval against Postgres", () => {
  let ctx;
  before(async () => {
    ctx = await setupApp();
  });
  after(() => ctx.close());

  test("the active build has a 384-dim vector per chunk, an HNSW index and the embedder's name", async () => {
    const { rows } = await ctx.pool.query(
      `SELECT b.embedding_model, count(*)::int AS n, count(c.embedding)::int AS embedded, max(vector_dims(c.embedding)) AS dims
         FROM kb_builds b JOIN kb_chunks c ON c.build_id = b.id WHERE b.is_active GROUP BY b.embedding_model`,
    );
    assert.equal(rows[0].embedding_model, "hash-384");
    assert.equal(rows[0].embedded, rows[0].n);
    assert.equal(rows[0].dims, 384);
    const idx = await ctx.pool.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'kb_chunks_embedding_hnsw'");
    assert.match(idx.rows[0].indexdef, /hnsw .*vector_cosine_ops/);
  });

  test("all three modes find the refund policy; hybrid reports ranks from both lists", async () => {
    for (const mode of ["bm25", "vector", "hybrid"]) {
      const out = await ctx.retriever.search("Can I get a refund if I cancel?", { mode, limit: 6 });
      assert.ok(out.length > 0, mode);
      assert.ok(out.some((c) => /refund/i.test(c.url + c.title)), `${mode}: ${out.map((c) => c.url).join(", ")}`);
    }
    const hybrid = await ctx.retriever.search("refund policy", { mode: "hybrid" });
    assert.ok(hybrid.some((c) => c.ranks.bm25 && c.ranks.vector));
    const vector = await ctx.retriever.search("refund policy", { mode: "vector" });
    assert.ok(vector.every((c) => c.ranks.vector && !c.ranks.bm25));
  });

  test("type filter applies to the vector half too", async () => {
    const out = await ctx.retriever.search("course fees", { mode: "vector", types: ["faq"] });
    assert.ok(out.length && out.every((c) => c.type === "faq"));
  });

  test("a build embedded by another model, or a failing embedder, falls back to BM25", async () => {
    const other = new Retriever({ index: ctx.index, embedder: { name: "other-model", embed: async () => [] }, vectorStore: { search: async () => [] } });
    const a = await other.search("refund policy", { mode: "vector" });
    assert.ok(a.length && a.every((c) => c.ranks.bm25));
    const broken = new Retriever({
      index: ctx.index,
      embedder: { name: ctx.index.embeddingModel, embed: async () => { throw new Error("model missing"); } },
      vectorStore: { search: async () => [] },
    });
    const b = await broken.search("refund policy", { mode: "hybrid" });
    assert.ok(b.length && b.every((c) => c.ranks.bm25 && !c.ranks.vector));
  });

  test("a chat answer streams {sources} and stores its citations on the turn", async () => {
    const r = await request(ctx.app)
      .post("/api/chat")
      .set("origin", ORIGIN)
      .set("content-type", "application/json")
      .send({ messages: [{ role: "user", content: "What is your refund policy?" }], session: "s-cite-1", page: "/" })
      .expect(200);
    const events = sseEvents(r.text);
    const src = events.find((e) => e.sources);
    assert.ok(src, "sources event present");
    assert.ok(src.sources.length >= 1 && src.sources.length <= 3);
    for (const s of src.sources) assert.ok(s.id && s.url && s.title);
    assert.ok(events.findIndex((e) => e.sources) < events.findIndex((e) => e.done), "sources come before done");
    const { rows } = await ctx.pool.query(
      "SELECT t.citations FROM chat_turns t JOIN conversations c ON c.id = t.conversation_id WHERE c.session_key = 's-cite-1'",
    );
    assert.deepEqual(rows[0].citations.map((c) => c.id), src.sources.map((s) => s.id));
  });
});
