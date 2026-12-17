// Embedders turn text into unit-length vectors for the dense half of retrieval. Same pattern as the LLM:
// an interface with a real implementation and a deterministic one for tests.
//
//   interface Embedder {
//     name: string                    // stored on each KB build; queries only meet vectors of the same model
//     dim: number                     // must match the vector(384) column
//     embed(texts: string[], { kind: "query" | "passage" }): Promise<number[][]>
//   }

import { tokenize } from "./bm25.js";

export const EMBEDDING_DIM = 384;

function normalize(v) {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}

function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Deterministic "fake" embedder: feature hashing of stemmed words and character trigrams into 384 signed
 * buckets. No model, no download, identical output on every machine, so tests and CI can exercise the
 * whole vector path (pgvector, HNSW, fusion) and assert exact rankings. The trigrams make it a little
 * fuzzy (typos and word forms still overlap), which is enough to behave differently from BM25.
 */
export class HashEmbedder {
  constructor({ dim = EMBEDDING_DIM } = {}) {
    this.dim = dim;
    this.name = `hash-${dim}`;
  }

  vector(text) {
    const v = new Array(this.dim).fill(0);
    const add = (feature, w) => {
      const h = fnv1a(feature);
      v[h % this.dim] += h & 0x80000000 ? -w : w;
    };
    for (const t of tokenize(text)) {
      add(`w:${t}`, 1);
      const padded = `<${t}>`;
      for (let i = 0; i + 3 <= padded.length; i++) add(`c:${padded.slice(i, i + 3)}`, 0.35);
    }
    return normalize(v);
  }

  async embed(texts) {
    return texts.map((t) => this.vector(t));
  }
}

// bge models are trained with this instruction in front of short queries (not passages).
const QUERY_PREFIX = {
  "Xenova/bge-small-en-v1.5": "Represent this sentence for searching relevant passages: ",
  "Xenova/bge-base-en-v1.5": "Represent this sentence for searching relevant passages: ",
};

/**
 * A small sentence-embedding model run in-process with transformers.js (ONNX Runtime). The Docker image
 * downloads the model at build time; at runtime remote downloads are off unless EMBEDDING_ALLOW_DOWNLOAD,
 * so a container never reaches the internet for it. The module is imported lazily: processes that use the
 * fake embedder never load ONNX Runtime.
 */
export class LocalEmbedder {
  constructor({ model, cacheDir, allowDownload = false, batchSize = 32, logger } = {}) {
    this.name = model;
    this.dim = EMBEDDING_DIM;
    this.cacheDir = cacheDir;
    this.allowDownload = allowDownload;
    this.batchSize = batchSize;
    this.logger = logger;
    this.extractor = null;
  }

  async load() {
    this.extractor ??= (async () => {
      const t0 = Date.now();
      const { pipeline, env } = await import("@huggingface/transformers");
      env.allowRemoteModels = this.allowDownload;
      if (this.cacheDir) env.cacheDir = this.cacheDir;
      const extractor = await pipeline("feature-extraction", this.name, { dtype: "q8" });
      this.logger?.info({ model: this.name, ms: Date.now() - t0 }, "embedding model loaded");
      return extractor;
    })().catch((err) => {
      this.extractor = null;
      throw err;
    });
    return this.extractor;
  }

  async embed(texts, { kind = "passage" } = {}) {
    const extractor = await this.load();
    const prefix = kind === "query" ? QUERY_PREFIX[this.name] || "" : "";
    const out = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize).map((t) => prefix + t);
      const tensor = await extractor(batch, { pooling: "cls", normalize: true });
      const rows = tensor.tolist();
      if (rows[0]?.length !== this.dim) throw new Error(`${this.name} returned ${rows[0]?.length}-dim vectors, expected ${this.dim}`);
      out.push(...rows);
    }
    return out;
  }
}

export function createEmbedder(env, logger) {
  if (env.EMBEDDER === "local") {
    return new LocalEmbedder({
      model: env.EMBEDDING_MODEL,
      cacheDir: env.EMBEDDING_CACHE_DIR || undefined,
      allowDownload: env.EMBEDDING_ALLOW_DOWNLOAD,
      logger,
    });
  }
  return new HashEmbedder();
}

/** pgvector's text input format. */
export const toPgVector = (v) => `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(6) : "0")).join(",")}]`;
