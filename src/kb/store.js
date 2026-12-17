// Knowledge-base builds in Postgres: write a complete build, then switch the active build in one
// transaction and NOTIFY every app process to reload its in-memory search index.

import { withTransaction } from "../db/pool.js";
import { chunkDoc, dedupeChunks, embeddingText, words } from "./chunker.js";
import { toPgVector } from "../retrieval/embedder.js";
import { markdownDocs, sitemapDocs } from "./sources.js";

export const KB_CHANNEL = "kb_updated";
const KEEP_BUILDS = 3;

export async function loadActiveChunks(db) {
  const { rows } = await db.query(
    `SELECT c.id, c.url, c.title, c.type, c.section, c.text, b.id AS build_id, b.embedding_model
       FROM kb_builds b JOIN kb_chunks c ON c.build_id = b.id
      WHERE b.is_active ORDER BY c.ord`,
  );
  const version = rows[0]?.build_id ?? 0;
  const embeddingModel = rows[0]?.embedding_model ?? null;
  return { version, embeddingModel, chunks: rows.map(({ build_id: _b, embedding_model: _m, ...c }) => c) };
}

export async function activeBuild(db) {
  const { rows } = await db.query("SELECT id, source, stats, embedding_model, finished_at FROM kb_builds WHERE is_active");
  return rows[0] || null;
}

/**
 * Writes chunks (and their embeddings, when given) as a new build and makes it the active one.
 * Returns the build id. Embeddings are computed before this is called, outside the transaction.
 */
export async function writeBuild(pool, chunks, { source, stats = {}, embeddings = null, embeddingModel = null }) {
  if (embeddings && embeddings.length !== chunks.length) throw new Error("one embedding per chunk expected");
  return withTransaction(pool, async (db) => {
    const { rows } = await db.query("INSERT INTO kb_builds (source, stats, embedding_model) VALUES ($1, $2, $3) RETURNING id", [
      source,
      stats,
      embeddings ? embeddingModel : null,
    ]);
    const buildId = rows[0].id;
    // Bulk insert with unnest: one round trip for the whole build, vectors included.
    await db.query(
      `INSERT INTO kb_chunks (build_id, url, title, type, section, text, words, ord, embedding)
       SELECT $1, url, title, type, section, text, words, ord, emb::vector
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[], $8::int[], $9::text[])
              AS t (url, title, type, section, text, words, ord, emb)`,
      [
        buildId,
        chunks.map((c) => c.url),
        chunks.map((c) => c.title),
        chunks.map((c) => c.type),
        chunks.map((c) => c.section || ""),
        chunks.map((c) => c.text),
        chunks.map((c) => Math.max(1, words(c.text))),
        chunks.map((_, i) => i),
        chunks.map((_, i) => (embeddings ? toPgVector(embeddings[i]) : null)),
      ],
    );
    await db.query("UPDATE kb_builds SET is_active = false WHERE is_active");
    await db.query("UPDATE kb_builds SET status = 'ready', is_active = true, finished_at = now() WHERE id = $1", [buildId]);
    await db.query(
      `DELETE FROM kb_builds WHERE id IN (SELECT id FROM kb_builds WHERE NOT is_active ORDER BY id DESC OFFSET $1)`,
      [KEEP_BUILDS - 1],
    );
    await db.query(`SELECT pg_notify($1, $2)`, [KB_CHANNEL, String(buildId)]);
    return buildId;
  });
}

/**
 * Full build: markdown folder plus (optionally) a sitemap crawl. Pages the crawl could not fetch this time
 * keep their chunks from the previous active build, so a flaky site never empties the bot's knowledge.
 */
export async function buildKnowledgeBase(pool, { markdownDir, sitemapUrl, brandName = "", fetchImpl, logger, embedder } = {}) {
  const docs = [];
  const sources = [];
  let failed = [];
  if (sitemapUrl) {
    const crawl = await sitemapDocs(sitemapUrl, { fetchImpl, brandName, logger });
    docs.push(...crawl.docs);
    failed = crawl.failed;
    sources.push("sitemap");
  }
  if (markdownDir) {
    docs.push(...(await markdownDocs(markdownDir)));
    sources.push("markdown");
  }
  let chunks = dedupeChunks(docs.flatMap(chunkDoc));

  let kept = 0;
  if (failed.length) {
    const failedUrls = new Set(failed.map((f) => f.url));
    const previous = (await loadActiveChunks(pool)).chunks.filter((c) => failedUrls.has(c.url));
    kept = previous.length;
    chunks.push(...previous.map(({ id: _id, ...c }) => c));
  }
  chunks = chunks.sort((a, b) => a.url.localeCompare(b.url));
  if (!chunks.length) throw new Error("knowledge base build produced no chunks");

  const byType = chunks.reduce((m, c) => ((m[c.type] = (m[c.type] || 0) + 1), m), {});
  const stats = {
    docs: docs.length,
    chunks: chunks.length,
    words: chunks.reduce((n, c) => n + words(c.text), 0),
    byType,
    failed: failed.length,
    keptFromPrevious: kept,
  };
  let embeddings = null;
  if (embedder) {
    const t0 = Date.now();
    embeddings = await embedder.embed(chunks.map(embeddingText), { kind: "passage" });
    stats.embeddingModel = embedder.name;
    stats.embedMs = Date.now() - t0;
  }
  const buildId = await writeBuild(pool, chunks, { source: sources.join("+"), stats, embeddings, embeddingModel: embedder?.name });
  logger?.info?.({ buildId, ...stats }, "knowledge base build active");
  return { buildId, stats, failed };
}
