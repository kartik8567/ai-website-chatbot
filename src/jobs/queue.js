// A small, durable job queue on Postgres. Jobs are inserted in the same transaction as the data that
// needs them (a lead row and its "notify" job commit together: the transactional-outbox pattern). Workers
// claim jobs with FOR UPDATE SKIP LOCKED, so any number of workers can run without double-processing.
// Failures retry with exponential back-off; after max_attempts a job is marked dead for inspection.

export const JOBS_CHANNEL = "jobs_ready";

/**
 * @param {import("pg").PoolClient | import("pg").Pool} db
 * @param {string} kind
 * @param {object} payload
 * @param {{ runAt?: Date, dedupeKey?: string, maxAttempts?: number }} [opts]
 */
export async function enqueue(db, kind, payload, { runAt, dedupeKey, maxAttempts = 6 } = {}) {
  const { rows } = await db.query(
    `INSERT INTO jobs (kind, payload, run_at, dedupe_key, max_attempts)
     VALUES ($1, $2, COALESCE($3, now()), $4, $5)
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [kind, payload, runAt ?? null, dedupeKey ?? null, maxAttempts],
  );
  await db.query("SELECT pg_notify($1, $2)", [JOBS_CHANNEL, kind]);
  return rows[0]?.id ?? null;
}

/** Claims up to `limit` due jobs for this worker. */
export async function claim(db, workerId, { limit = 1, kinds } = {}) {
  const { rows } = await db.query(
    `UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_by = $1, locked_at = now()
      WHERE id IN (
        SELECT id FROM jobs
         WHERE status = 'queued' AND run_at <= now() AND ($3::text[] IS NULL OR kind = ANY($3))
         ORDER BY run_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT $2)
     RETURNING id, kind, payload, attempts, max_attempts`,
    [workerId, limit, kinds ?? null],
  );
  return rows;
}

export async function complete(db, id) {
  await db.query("UPDATE jobs SET status = 'done', finished_at = now(), locked_by = NULL, last_error = NULL WHERE id = $1", [id]);
}

/** Back-off: 10 s, 40 s, 2.5 min, 10 min, 40 min … capped at 6 h. */
export function backoffMs(attempt) {
  return Math.min(10_000 * 4 ** (attempt - 1), 6 * 60 * 60 * 1000);
}

export async function fail(db, job, err) {
  const dead = job.attempts >= job.max_attempts;
  await db.query(
    `UPDATE jobs SET status = $2, last_error = $3, locked_by = NULL,
            run_at = CASE WHEN $2 = 'queued' THEN now() + ($4 || ' milliseconds')::interval ELSE run_at END,
            finished_at = CASE WHEN $2 = 'dead' THEN now() ELSE NULL END
      WHERE id = $1`,
    [job.id, dead ? "dead" : "queued", String(err?.message || err).slice(0, 2000), String(backoffMs(job.attempts))],
  );
  return dead ? "dead" : "retry";
}

/** Jobs left 'running' by a worker that crashed go back to the queue. */
export async function requeueStale(db, { olderThanMs = 5 * 60 * 1000 } = {}) {
  const { rowCount } = await db.query(
    `UPDATE jobs SET status = 'queued', locked_by = NULL
      WHERE status = 'running' AND locked_at < now() - ($1 || ' milliseconds')::interval`,
    [String(olderThanMs)],
  );
  return rowCount;
}
