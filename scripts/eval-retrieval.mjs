// Retrieval-only evaluation: how often BM25, vector search and hybrid (BM25 + vector, RRF) put a passage
// that answers the question in the top results. Runs in-process over the markdown knowledge base, with the
// same chunker and Retriever as the app, vectors held in memory (no server, no database, no model calls).
//
//   node scripts/eval-retrieval.mjs [knowledgeDir]                 # fake (hash) embedder
//   EMBEDDER=local node scripts/eval-retrieval.mjs                 # bge-small-en-v1.5 via transformers.js
//   docker compose run --rm app node scripts/eval-retrieval.mjs   # local model, as baked into the image
//
// Each query is phrased the way a visitor would type it (not copied from the FAQ headings). A result counts
// as a hit when its text (or URL) matches the expected pattern. Reports hit@1, hit@3, hit@6 (the number of
// passages auto-injected per message) and MRR, per mode.

import { markdownDocs } from "../src/kb/sources.js";
import { chunkDoc, dedupeChunks, embeddingText } from "../src/kb/chunker.js";
import { Bm25Index } from "../src/retrieval/bm25.js";
import { createEmbedder } from "../src/retrieval/embedder.js";
import { MemoryVectorStore, Retriever } from "../src/retrieval/retriever.js";

const DIR = process.argv[2] || "knowledge";

const QUERIES = [
  ["how much is the ai engineer program", /AI Engineer[^.]*₹41,500|₹41,500/],
  ["data analyst course price", /₹19,500/],
  ["can I pay in instalments", /\bEMI\b/],
  ["is the emi interest free", /no-cost|interest/i],
  ["do prices include tax", /GST/],
  ["invoice in my company name", /GSTIN/],
  ["when is the next AI engineer cohort", /6 February 2027|Saturday 6 February/],
  ["start date for python foundations", /16 January 2027/],
  ["what time are the live sessions", /10:00 AM|10 AM/],
  ["what if I miss a class", /recording|recorded/i],
  ["how many students in one batch", /40/],
  ["money back policy", /refund/i],
  ["move my seat to a later batch", /transfer/i],
  ["will you get me a job", /guarantee/i],
  ["which companies hire your students", /Northwind|Contoso|Fabrikam/],
  ["is there an internship", /internship/i],
  ["do I get a certificate at the end", /certificate/i],
  ["power bi exam prep", /PL-300/],
  ["aws certification course", /SAA-C03/],
  ["are vendor exam fees included", /exam fee|vendor/i],
  ["which tools are in the data analyst program", /Power BI/],
  ["projects in the ai engineer program", /project/i],
  ["prerequisites for applied machine learning", /(Python|code|coding)/i],
  ["minimum laptop specs", /RAM|GB/i],
  ["does it work on a macbook", /Mac/i],
  ["forgot my dashboard password", /reset|password/i],
  ["didn't get the welcome email", /confirmation email|spam/i],
  ["payment failed but money deducted", /deducted|bank|refund/i],
  ["can my employer sponsor my fee", /employer|company/i],
  ["team training for my company", /corporate|team/i],
  ["joining from the US", /outside India|abroad|international/i],
  ["is the blockchain course running", /Blockchain/i],
  ["flutter app development course", /Flutter/i],
  ["free webinar", /webinar/i],
  ["mock interviews add-on", /Interview Prep/i],
  ["sql practice add-on", /SQL Bootcamp/i],
  ["what is rag", /retrieval/i],
  ["data analyst or data engineer which is better", /Data Engineer/i],
  ["can I study while working a full-time job", /working|full-time|hours a week/i],
  ["do you teach in hindi", /English|Hindi|language/i],
  // Paraphrases with few words in common with the KB text: where dense vectors should help.
  ["I want my money returned", /refund/i],
  ["I can't make it to this cohort, can I join the next one instead", /transfer|later batch/i],
  ["what will I be able to build after the AI course", /project/i],
  ["is there someone to help me if I get stuck", /mentor|doubt|support/i],
  ["how do I prove to employers that I finished", /certificate/i],
  ["I have never written code before", /no coding|beginner|Python Foundations|from scratch/i],
  ["will my computer be good enough", /RAM|GB|laptop/i],
  ["can I talk to a human", /WhatsApp|call|advisor/i],
  ["how long does it take to finish", /weeks|months/i],
  ["what happens if my card payment fails", /deducted|bank|payment/i],
];

const docs = await markdownDocs(DIR);
const chunks = dedupeChunks(docs.flatMap(chunkDoc)).map((c, i) => ({ id: i + 1, ...c }));
const bm25 = new Bm25Index(chunks);
const embedder = createEmbedder({
  EMBEDDER: process.env.EMBEDDER || "fake",
  EMBEDDING_MODEL: process.env.EMBEDDING_MODEL || "Xenova/bge-small-en-v1.5",
  EMBEDDING_CACHE_DIR: process.env.EMBEDDING_CACHE_DIR || "",
  EMBEDDING_ALLOW_DOWNLOAD: process.env.EMBEDDING_ALLOW_DOWNLOAD === "true",
});
const tEmbed = performance.now();
const vectors = await embedder.embed(chunks.map(embeddingText), { kind: "passage" });
const embedMs = performance.now() - tEmbed;
const retriever = new Retriever({
  index: { version: 1, embeddingModel: embedder.name, search: (q, o) => bm25.search(q, o) },
  embedder,
  vectorStore: new MemoryVectorStore(chunks, vectors),
});

const pct = (n) => `${((100 * n) / QUERIES.length).toFixed(1)}%`;
console.log(`${chunks.length} chunks, ${QUERIES.length} labelled queries, embedder ${embedder.name} (${(embedMs / 1000).toFixed(1)} s to embed the KB)\n`);
console.log("| Mode | hit@1 | hit@3 | hit@6 | MRR | ms/query |");
console.log("|---|---|---|---|---|---|");
const allMisses = {};
for (const mode of ["bm25", "vector", "hybrid"]) {
  let h1 = 0, h3 = 0, h6 = 0, rr = 0;
  const misses = [];
  const t0 = performance.now();
  for (const [q, re] of QUERIES) {
    const results = await retriever.search(q, { limit: 6, perUrl: 3, mode });
    const rank = results.findIndex((r) => re.test(r.text) || re.test(r.url) || re.test(r.section || "")) + 1;
    if (rank === 1) h1++;
    if (rank && rank <= 3) h3++;
    if (rank) h6++;
    if (rank) rr += 1 / rank;
    else misses.push(q);
  }
  const ms = (performance.now() - t0) / QUERIES.length;
  console.log(`| ${mode} | ${pct(h1)} | ${pct(h3)} | ${pct(h6)} | ${(rr / QUERIES.length).toFixed(3)} | ${ms.toFixed(2)} |`);
  allMisses[mode] = misses;
}
console.log("");
for (const [mode, misses] of Object.entries(allMisses)) if (misses.length) console.log(`${mode} misses: ${misses.join(" | ")}`);
