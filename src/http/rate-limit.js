// Fixed-window rate limiting backed by Postgres, so the limit holds across every app replica (the old
// serverless version kept counters in each warm instance's memory). One upsert per request; if the database
// is unreachable the limiter fails open and logs, rather than taking the chat down with it.

export function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

export async function hit(db, bucket, windowMs) {
  const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);
  const { rows } = await db.query(
    `INSERT INTO rate_limits (bucket, window_start, hits) VALUES ($1, $2, 1)
     ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1
     RETURNING hits`,
    [bucket, windowStart],
  );
  return { hits: rows[0].hits, resetAt: windowStart.getTime() + windowMs };
}

/**
 * @param {{ name: string, limit: number, windowMs: number, key?: (req) => string|null,
 *           message?: string, timeoutMs?: number }} opts  key() returning null skips the check (e.g. no
 * session id). A slow database must not hold the chat up: past timeoutMs the request is let through.
 */
export function rateLimit(pool, logger, { name, limit, windowMs, key = clientIp, message, timeoutMs = 1500 }) {
  return async (req, res, next) => {
    const k = key(req);
    if (!k) return next();
    try {
      const counted = hit(pool, `${name}:${k}`, windowMs);
      counted.catch(() => {}); // a late failure after the timeout is already logged below
      let timer;
      const budget = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`rate limiter slower than ${timeoutMs} ms`)), timeoutMs);
      });
      const { hits, resetAt } = await Promise.race([counted, budget]).finally(() => clearTimeout(timer));
      res.set("RateLimit-Limit", String(limit));
      res.set("RateLimit-Remaining", String(Math.max(0, limit - hits)));
      if (hits > limit) {
        res.set("Retry-After", String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
        return res.status(429).json({ error: message || "Too many requests. Please try again in a few minutes." });
      }
    } catch (err) {
      logger?.warn({ err, name }, "rate limiter unavailable; allowing request");
    }
    next();
  };
}

export async function purgeOldWindows(db, olderThanMs = 24 * 60 * 60 * 1000) {
  const { rowCount } = await db.query("DELETE FROM rate_limits WHERE window_start < now() - ($1 || ' milliseconds')::interval", [
    String(olderThanMs),
  ]);
  return rowCount;
}
