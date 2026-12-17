// Hybrid retrieval: BM25 (exact words, course codes, prices) + dense vectors (meaning, paraphrases),
// merged with reciprocal rank fusion.
//
//   1. BM25 over the in-memory index        -> top 20 chunk ids, ranked
//   2. pgvector cosine search (HNSW)        -> top 20 chunk ids, ranked
//   3. RRF: score(chunk) = sum over lists of 1 / (k + rank), k = 60
//   4. at most `perUrl` chunks per page, then the top `limit`
//
// RRF only uses ranks, so the two scores (BM25 is unbounded, cosine is 0..1) never need calibrating
// against each other. If the vector half fails (model not loaded, DB hiccup, a build written by another
// embedder) the retriever logs it and answers from BM25 alone: the chat never fails on retrieval.

import { toPgVector } from "./embedder.js";

export const RRF_K = 60;
const CANDIDATES = 20;

/** Reciprocal rank fusion of ranked lists of chunks (each list best-first). Returns fused, best-first. */
export function reciprocalRankFusion(lists, { k = RRF_K } = {}) {
  const fused = new Map();
  lists.forEach(({ name, items }) => {
    items.forEach((item, i) => {
      const entry = fused.get(item.id) || { chunk: item, score: 0, ranks: {} };
      entry.score += 1 / (k + i + 1);
      entry.ranks[name] = i + 1;
      fused.set(item.id, entry);
    });
  });
  return [...fused.values()].sort((a, b) => b.score - a.score || a.chunk.id - b.chunk.id);
}

function capPerUrl(entries, { perUrl, limit }) {
  const out = [];
  const count = new Map();
  for (const e of entries) {
    const n = count.get(e.chunk.url) || 0;
    if (n >= perUrl) continue;
    count.set(e.chunk.url, n + 1);
    out.push(e);
    if (out.length >= limit) break;
  }
  return out;
}

/** Nearest chunks of the active build in Postgres (pgvector HNSW index, cosine distance). */
export class PgVectorStore {
  constructor(pool) {
    this.pool = pool;
  }

  async search(vector, { buildId, limit = CANDIDATES, types } = {}) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      // Iterative scans keep walking the HNSW graph until enough rows pass the build/type filter.
      await client.query("SET LOCAL hnsw.ef_search = 64");
      await client.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
      const { rows } = await client.query(
        `SELECT id, url, title, type, section, text, 1 - (embedding <=> $1::vector) AS similarity
           FROM kb_chunks
          WHERE build_id = $2 AND embedding IS NOT NULL AND ($3::text[] IS NULL OR type = ANY ($3))
          ORDER BY embedding <=> $1::vector
          LIMIT $4`,
        [toPgVector(vector), buildId, types?.length ? types : null, limit],
      );
      await client.query("COMMIT");
      return rows.map((r) => ({ ...r, id: Number(r.id), similarity: Number(r.similarity) }));
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

/** Brute-force cosine search over vectors held in memory (offline eval, no database). */
export class MemoryVectorStore {
  constructor(chunks, vectors) {
    this.items = chunks.map((c, i) => ({ chunk: c, v: vectors[i] }));
  }

  async search(vector, { limit = CANDIDATES, types } = {}) {
    return this.items
      .filter((it) => !types || types.includes(it.chunk.type))
      .map((it) => ({ ...it.chunk, similarity: it.v.reduce((s, x, i) => s + x * vector[i], 0) }))
      .sort((a, b) => b.similarity - a.similarity || a.id - b.id)
      .slice(0, limit);
  }
}

export class Retriever {
  /**
   * @param {object} o
   * @param {{search: Function, version: number, embeddingModel: string|null}} o.index  in-memory BM25 index
   * @param {{name: string, embed: Function}} [o.embedder]
   * @param {{search: Function}} [o.vectorStore]
   * @param {"hybrid"|"bm25"|"vector"} [o.mode]
   */
  constructor({ index, embedder = null, vectorStore = null, mode = "hybrid", logger }) {
    Object.assign(this, { index, embedder, vectorStore, mode, logger });
  }

  /** Whether the vector half can run: an embedder, a store, and a build embedded by the same model. */
  get vectorReady() {
    return !!(this.embedder && this.vectorStore && this.index.embeddingModel === this.embedder.name);
  }

  async vectorSearch(query, { types, limit = CANDIDATES } = {}) {
    const [qv] = await this.embedder.embed([query], { kind: "query" });
    return this.vectorStore.search(qv, { buildId: this.index.version, limit, types });
  }

  /**
   * Best chunks for a query. Each result is the chunk plus `score` and `ranks` ({bm25, vector}: where it
   * placed in each list), so callers and the admin view can see why a chunk was picked.
   */
  async search(query, { limit = 6, perUrl = 3, types, mode = this.mode } = {}) {
    const q = String(query || "").trim();
    if (!q) return [];
    const useBm25 = mode !== "vector" || !this.vectorReady;
    const useVector = mode !== "bm25" && this.vectorReady;
    if (mode !== "bm25" && !this.vectorReady && this.embedder) {
      this.logger?.debug({ build: this.index.embeddingModel, embedder: this.embedder.name }, "vector search unavailable; BM25 only");
    }

    const lists = [];
    if (useBm25) lists.push({ name: "bm25", items: this.index.search(q, { limit: CANDIDATES, perUrl: CANDIDATES, types }) });
    if (useVector) {
      try {
        lists.push({ name: "vector", items: await this.vectorSearch(q, { types }) });
      } catch (err) {
        this.logger?.warn({ err }, "vector search failed; falling back to BM25");
        if (!useBm25) lists.push({ name: "bm25", items: this.index.search(q, { limit: CANDIDATES, perUrl: CANDIDATES, types }) });
      }
    }
    const fused = lists.length === 1
      ? lists[0].items.map((chunk, i) => ({ chunk, score: 1 / (RRF_K + i + 1), ranks: { [lists[0].name]: i + 1 } }))
      : reciprocalRankFusion(lists);
    return capPerUrl(fused, { perUrl, limit }).map(({ chunk, score, ranks }) => {
      const { similarity: _s, score: _b, ...c } = chunk;
      return { ...c, score: Math.round(score * 10000) / 10000, ranks };
    });
  }
}
