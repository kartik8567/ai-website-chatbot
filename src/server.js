// API server entry point: validate config, connect to Postgres, load the knowledge index, serve, and shut
// down gracefully on SIGTERM/SIGINT (stop accepting, let in-flight chat streams finish, close the pool).

import { loadEnv } from "./config/env.js";
import { loadBrand } from "./config/brand.js";
import { createLogger } from "./logger.js";
import { createPool } from "./db/pool.js";
import { createProvider } from "./llm/provider.js";
import { KnowledgeIndex } from "./retrieval/kb-index.js";
import { PromptBuilder } from "./chat/prompt.js";
import { ChatService } from "./chat/service.js";
import { createApp, shutdownTracker } from "./http/app.js";

let env;
try {
  env = loadEnv();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const logger = createLogger(env, "api");
const brand = loadBrand(env.BRAND_FILE);
const pool = createPool(env, logger);
const provider = createProvider(env, logger);
const index = new KnowledgeIndex(pool, logger);
const prompts = new PromptBuilder(brand, env.KNOWLEDGE_DIR);
const chat = new ChatService({ pool, provider, index, prompts, brand, env, logger });
const shutdown = shutdownTracker();

await index.start();
if (!index.size) logger.warn("knowledge base is empty: run `npm run kb:build` (the migrate service does this in Docker)");
const app = createApp({ env, brand, pool, logger, chat, index, shutdown });

const server = app.listen(env.PORT, env.HOST, () => {
  logger.info({ port: env.PORT, provider: provider.name, kbChunks: index.size }, "server listening");
});
server.keepAliveTimeout = 65_000; // longer than a typical load balancer idle timeout (ALB: 60 s)
server.headersTimeout = 66_000;

let stopping = false;
async function stop(signal) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal, inflight: shutdown.inflight }, "shutting down");
  const drained = shutdown.drain(env.SHUTDOWN_TIMEOUT_MS); // /readyz now fails, so the load balancer stops sending
  server.close();
  server.closeIdleConnections();
  const clean = await drained;
  if (!clean) logger.warn("shutdown timeout: closing remaining streams");
  server.closeAllConnections();
  await index.stop();
  await pool.end();
  logger.info("bye");
  process.exit(0);
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
process.on("unhandledRejection", (err) => logger.error({ err }, "unhandled rejection"));
