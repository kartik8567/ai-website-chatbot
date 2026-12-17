// Rebuilds the knowledge base and makes it active (every app replica reloads its index via NOTIFY).
//
//   node scripts/build-kb.mjs                              # markdown folder only (KNOWLEDGE_DIR, default knowledge/)
//   node scripts/build-kb.mjs --sitemap https://site/sitemap.xml   # crawl the site too
//   KB_SITEMAP_URL=... node scripts/build-kb.mjs           # same, from the environment
//   node scripts/build-kb.mjs --dry-run                    # print stats, write nothing
//   node scripts/build-kb.mjs --no-embed                   # BM25 only (no vectors)
//
// In production the worker runs the same build on a schedule (KB_REBUILD_INTERVAL_HOURS).

import { loadEnv } from "../src/config/env.js";
import { loadBrand } from "../src/config/brand.js";
import { createLogger } from "../src/logger.js";
import { createPool } from "../src/db/pool.js";
import { buildKnowledgeBase } from "../src/kb/store.js";
import { markdownDocs } from "../src/kb/sources.js";
import { chunkDoc, dedupeChunks } from "../src/kb/chunker.js";
import { createEmbedder } from "../src/retrieval/embedder.js";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

if (process.argv.includes("--dry-run")) {
  const dir = arg("--dir") || process.env.KNOWLEDGE_DIR || "knowledge";
  const chunks = dedupeChunks((await markdownDocs(dir)).flatMap(chunkDoc));
  const byType = chunks.reduce((m, c) => ((m[c.type] = (m[c.type] || 0) + 1), m), {});
  console.log(`chunks ${chunks.length}`, byType);
  process.exit(0);
}

const env = loadEnv();
const logger = createLogger(env, "kb");
const brand = loadBrand(env.BRAND_FILE);
const pool = createPool(env, logger);
try {
  const { buildId, stats, failed } = await buildKnowledgeBase(pool, {
    markdownDir: arg("--dir") || env.KNOWLEDGE_DIR,
    sitemapUrl: arg("--sitemap") || env.KB_SITEMAP_URL || undefined,
    brandName: brand.name,
    logger,
    embedder: process.argv.includes("--no-embed") ? undefined : createEmbedder(env, logger),
  });
  console.log(`build ${buildId} active:`, stats);
  for (const f of failed) console.warn("skipped", f.url, f.error);
} finally {
  await pool.end();
}
