// One shared pg connection pool per process, plus small helpers for transactions.

import pg from "pg";

// BIGINT counts come back as strings by default; the counts here fit in a JS number.
pg.types.setTypeParser(20, (v) => Number(v));

export function createPool(env, logger) {
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: env.DATABASE_CONNECT_TIMEOUT_MS,
    statement_timeout: 15_000,
    application_name: "ai-website-chatbot",
    ssl: env.DATABASE_SSL ? { rejectUnauthorized: true } : undefined,
  });
  pool.on("error", (err) => logger?.error({ err }, "idle postgres client error"));
  return pool;
}

/** Runs fn(client) inside BEGIN/COMMIT, rolling back on any error. */
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
