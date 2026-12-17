// Downloads the embedding model into a folder once, at image build time, so containers never fetch it at
// runtime (EMBEDDING_ALLOW_DOWNLOAD stays false in production).
//
//   node scripts/fetch-model.mjs [model] [cacheDir]
//   default: Xenova/bge-small-en-v1.5 (384-dim, int8 ONNX, ~34 MB) into ./models

import { LocalEmbedder } from "../src/retrieval/embedder.js";

const model = process.argv[2] || process.env.EMBEDDING_MODEL || "Xenova/bge-small-en-v1.5";
const cacheDir = process.argv[3] || process.env.EMBEDDING_CACHE_DIR || "models";
const embedder = new LocalEmbedder({ model, cacheDir, allowDownload: true });
const [v] = await embedder.embed(["smoke test"], { kind: "query" });
console.log(`${model}: ${v.length}-dim vectors, cached in ${cacheDir}`);
