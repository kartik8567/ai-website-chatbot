// Shared test setup: a real Postgres database (TEST_DATABASE_URL, default: the compose database
// "aichatbot_test" on port 5642), migrated once, the knowledge base imported from ./knowledge, and an app
// built with the mock LLM. Tables are truncated between test files, never dropped.

import { loadEnv } from "../src/config/env.js";
import { loadBrand } from "../src/config/brand.js";
import { createLogger } from "../src/logger.js";
import { createPool } from "../src/db/pool.js";
import { migrate } from "../src/db/migrate.js";
import { buildKnowledgeBase } from "../src/kb/store.js";
import { KnowledgeIndex } from "../src/retrieval/kb-index.js";
import { HashEmbedder } from "../src/retrieval/embedder.js";
import { PgVectorStore, Retriever } from "../src/retrieval/retriever.js";
import { PromptBuilder } from "../src/chat/prompt.js";
import { ChatService } from "../src/chat/service.js";
import { MockProvider } from "../src/llm/mock.js";
import { createApp, shutdownTracker } from "../src/http/app.js";
import { hashPassword } from "../src/http/auth.js";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || "postgres://chatbot:chatbot@127.0.0.1:5642/aichatbot_test";
export const ORIGIN = "https://www.brightpath.example";
export const ADMIN = { email: "admin@brightpath.example", password: "correct-horse-battery" };

export function testEnv(overrides = {}) {
  return loadEnv({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_URL: TEST_DATABASE_URL,
    DATABASE_POOL_MAX: "10",
    DATABASE_CONNECT_TIMEOUT_MS: "30000",
    RATE_LIMIT_TIMEOUT_MS: "30000", // tests assert exact counts; never fail open on a slow CI database
    PUBLIC_BASE_URL: "http://localhost:8202",
    SESSION_SECRET: "test-only-secret-0123456789abcdefghijklmnop",
    ALLOWED_ORIGINS: `${ORIGIN},*.brightpath.example`,
    LLM_PROVIDER: "mock",
    ...overrides,
  });
}

/** Wipes the data tables (keeps the schema and the KB build). */
export async function resetData(pool) {
  await pool.query(
    "TRUNCATE leads, chat_turns, conversations, feedback, events, jobs, rate_limits, admin_sessions, users RESTART IDENTITY CASCADE",
  );
}

/** Tests use the deterministic hash embedder: no model download, identical vectors everywhere. */
export const embedder = new HashEmbedder();

let kbReady = false;
/** Pool + migrated schema + an active KB build. */
export async function setupDb(env = testEnv()) {
  const logger = createLogger(env, "test");
  const pool = createPool(env, logger);
  await migrate(pool, logger);
  await resetData(pool);
  if (!kbReady) {
    const { rows } = await pool.query("SELECT embedding_model FROM kb_builds WHERE is_active");
    if (rows[0]?.embedding_model !== embedder.name) {
      await buildKnowledgeBase(pool, { markdownDir: env.KNOWLEDGE_DIR, brandName: "Brightpath Academy", embedder });
    }
    kbReady = true;
  }
  return { pool, logger };
}

/** A full app over the test database. Returns { app, pool, env, brand, index, retriever, close }. */
export async function setupApp(overrides = {}) {
  const env = testEnv(overrides);
  const { pool, logger } = await setupDb(env);
  const brand = loadBrand(env.BRAND_FILE);
  const index = new KnowledgeIndex(pool, logger);
  await index.reload();
  const provider = new MockProvider({ delayMs: 0 });
  const prompts = new PromptBuilder(brand, env.KNOWLEDGE_DIR);
  const retriever = new Retriever({ index, embedder, vectorStore: new PgVectorStore(pool), mode: env.RETRIEVAL_MODE, logger });
  const chat = new ChatService({ pool, provider, retriever, prompts, brand, env, logger });
  const shutdown = shutdownTracker();
  const app = createApp({ env, brand, pool, logger, chat, index, shutdown });
  return {
    app, pool, env, brand, index, retriever, chat, shutdown, logger,
    async close() {
      await index.stop();
      await pool.end();
    },
  };
}

export async function createAdmin(pool, { email, password } = ADMIN) {
  await pool.query("INSERT INTO users (email, name, password_hash) VALUES ($1, 'Test Admin', $2) ON CONFLICT DO NOTHING", [
    email,
    await hashPassword(password),
  ]);
}

/** Parses an SSE body ("data: {...}\n\n" frames) into objects. */
export function sseEvents(text) {
  return text
    .split("\n\n")
    .map((f) => f.trim())
    .filter((f) => f.startsWith("data: "))
    .map((f) => JSON.parse(f.slice(6)));
}

export const textOf = (events) => events.filter((e) => e.t).map((e) => e.t).join("");
