// Worker process entry point: runs background jobs (lead emails and webhooks, KB rebuilds, cleanup).

import { loadEnv } from "./config/env.js";
import { loadBrand } from "./config/brand.js";
import { createLogger } from "./logger.js";
import { createPool } from "./db/pool.js";
import { createMailer } from "./mail/mailer.js";
import { createHandlers } from "./jobs/handlers.js";
import { createEmbedder } from "./retrieval/embedder.js";
import { Worker } from "./jobs/worker.js";

let env;
try {
  env = loadEnv();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const logger = createLogger(env, "worker");
const brand = loadBrand(env.BRAND_FILE);
const pool = createPool(env, logger);
const mailer = createMailer(env, brand);
if (!env.SMTP_URL) logger.warn("SMTP_URL not set: lead emails are kept in memory only");

const schedules = [{ kind: "maintenance.cleanup", everyMs: 60 * 60 * 1000 }];
if (env.KB_REBUILD_INTERVAL_HOURS > 0) schedules.push({ kind: "kb.rebuild", everyMs: env.KB_REBUILD_INTERVAL_HOURS * 3600 * 1000 });

const worker = new Worker({
  pool,
  logger,
  handlers: createHandlers({ pool, env, brand, mailer, logger, embedder: createEmbedder(env, logger) }),
  concurrency: env.WORKER_CONCURRENCY,
  pollMs: env.WORKER_POLL_MS,
  schedules,
});
await worker.start();

let stopping = false;
async function stop(signal) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, "worker shutting down");
  await worker.stop(env.SHUTDOWN_TIMEOUT_MS);
  mailer.close();
  await pool.end();
  process.exit(0);
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
