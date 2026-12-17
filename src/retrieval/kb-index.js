// Holds the BM25 index in memory for this process and keeps it in step with the active KB build:
// LISTEN kb_updated for instant reloads on every replica, plus a periodic version check as a safety net
// (a dropped LISTEN connection must not leave a replica on stale knowledge forever).

import { Bm25Index } from "./bm25.js";
import { KB_CHANNEL, loadActiveChunks } from "../kb/store.js";

export class KnowledgeIndex {
  constructor(pool, logger, { pollMs = 60_000 } = {}) {
    this.pool = pool;
    this.logger = logger;
    this.pollMs = pollMs;
    this.index = new Bm25Index([]);
    this.embeddingModel = null; // the embedder that wrote the active build's vectors (null: none)
    this.listener = null;
    this.timer = null;
    this.loading = null;
  }

  get version() {
    return this.index.version;
  }

  get size() {
    return this.index.size;
  }

  search(query, opts) {
    return this.index.search(query, opts);
  }

  async reload() {
    // Coalesce concurrent reloads.
    this.loading ??= (async () => {
      try {
        const { version, chunks, embeddingModel } = await loadActiveChunks(this.pool);
        this.embeddingModel = embeddingModel;
        if (version !== this.index.version || chunks.length !== this.index.size) {
          const t0 = Date.now();
          this.index = new Bm25Index(chunks, { version });
          this.logger?.info({ version, chunks: chunks.length, ms: Date.now() - t0 }, "knowledge index loaded");
        }
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  async start() {
    await this.reload();
    try {
      this.listener = await this.pool.connect();
      this.listener.on("notification", (msg) => {
        if (msg.channel === KB_CHANNEL) this.reload().catch((err) => this.logger?.error({ err }, "kb reload failed"));
      });
      this.listener.on("error", (err) => {
        this.logger?.warn({ err }, "kb listener connection lost; relying on polling");
        this.listener?.release(true);
        this.listener = null;
      });
      await this.listener.query(`LISTEN ${KB_CHANNEL}`);
    } catch (err) {
      this.logger?.warn({ err }, "kb LISTEN failed; relying on polling");
    }
    this.timer = setInterval(() => this.reload().catch(() => {}), this.pollMs);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    if (this.listener) {
      await this.listener.query(`UNLISTEN ${KB_CHANNEL}`).catch(() => {});
      this.listener.release();
      this.listener = null;
    }
  }
}
