// Admin API behind a login: leads (with status updates), conversations with transcripts, feedback,
// site events and a small overview. Lists use keyset pagination (?limit=&before=<id>), which stays fast on
// large tables, unlike OFFSET.

import express from "express";
import { z } from "zod";
import {
  COOKIE, cookieOptions, createSession, destroySession, readCookie, requireAdmin, sameOriginWrites, verifyLogin,
} from "../auth.js";
import { clientIp, rateLimit } from "../rate-limit.js";
import { activeBuild } from "../../kb/store.js";

const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  before: z.coerce.number().int().positive().optional(),
  q: z.string().trim().max(100).optional(),
});

function pageOf(rows, limit) {
  const more = rows.length > limit;
  const items = more ? rows.slice(0, limit) : rows;
  return { items, nextCursor: more ? items[items.length - 1].id : null };
}

const like = (q) => `%${q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;

export function adminApi({ pool, env, logger, index }) {
  const router = express.Router();
  router.use(express.json({ limit: "16kb" }));
  router.use(sameOriginWrites(env));

  router.post(
    "/login",
    rateLimit(pool, logger, {
      name: "login",
      limit: env.RATE_LOGIN_PER_15MIN,
      windowMs: 15 * 60 * 1000,
      timeoutMs: env.RATE_LIMIT_TIMEOUT_MS,
      key: clientIp,
      message: "Too many sign-in attempts. Try again in 15 minutes.",
    }),
    async (req, res) => {
      const { email, password } = z.object({ email: z.email().max(200), password: z.string().min(1).max(200) }).parse(req.body);
      const user = await verifyLogin(pool, email, password);
      if (!user) return res.status(401).json({ error: "Wrong email or password" });
      const { token, expiresAt } = await createSession(pool, user.id, {
        ttlHours: env.SESSION_TTL_HOURS,
        ip: clientIp(req),
        userAgent: req.get("user-agent"),
      });
      res.cookie(COOKIE, token, cookieOptions(env, expiresAt));
      res.json({ user });
    },
  );

  router.post("/logout", async (req, res) => {
    await destroySession(pool, readCookie(req));
    res.clearCookie(COOKIE, cookieOptions(env));
    res.json({ ok: true });
  });

  router.use(requireAdmin(pool));

  router.get("/me", (req, res) => res.json({ user: req.user }));

  router.get("/overview", async (req, res) => {
    const { rows } = await pool.query(`
      SELECT
        (SELECT count(*) FROM leads) AS leads,
        (SELECT count(*) FROM leads WHERE status = 'new') AS new_leads,
        (SELECT count(*) FROM leads WHERE created_at > now() - interval '7 days') AS leads_7d,
        (SELECT count(*) FROM conversations) AS conversations,
        (SELECT count(*) FROM conversations WHERE updated_at > now() - interval '7 days') AS conversations_7d,
        (SELECT count(*) FROM feedback WHERE rating = 'up') AS thumbs_up,
        (SELECT count(*) FROM feedback WHERE rating = 'down') AS thumbs_down,
        (SELECT count(*) FROM events WHERE created_at > now() - interval '7 days') AS events_7d,
        (SELECT count(*) FROM jobs WHERE status = 'queued') AS jobs_queued,
        (SELECT count(*) FROM jobs WHERE status = 'dead') AS jobs_dead,
        (SELECT coalesce(round(avg(latency_ms)), 0) FROM chat_turns WHERE created_at > now() - interval '7 days') AS avg_latency_ms`);
    const build = await activeBuild(pool);
    res.json({ ...rows[0], kb: { buildId: build?.id ?? null, chunks: index.size, stats: build?.stats ?? null, embeddingModel: build?.embedding_model ?? null, builtAt: build?.finished_at ?? null } });
  });

  router.get("/leads", async (req, res) => {
    const q = page.extend({
      status: z.enum(["new", "contacted", "qualified", "enrolled", "closed"]).optional(),
      type: z.enum(["chat_lead", "student_support", "callback", "contact"]).optional(),
    }).parse(req.query);
    const { rows } = await pool.query(
      `SELECT l.id, l.type, l.status, l.name, l.phone, l.email, l.interest, l.best_time, l.notes, l.page,
              l.session_key, l.source, l.created_at, c.id AS conversation_id
         FROM leads l LEFT JOIN conversations c ON c.session_key = l.session_key
        WHERE ($1::bigint IS NULL OR l.id < $1)
          AND ($2::text IS NULL OR l.status = $2)
          AND ($3::text IS NULL OR l.type = $3)
          AND ($4::text IS NULL OR l.name ILIKE $4 OR l.phone ILIKE $4 OR l.email ILIKE $4 OR l.interest ILIKE $4)
        ORDER BY l.id DESC LIMIT $5`,
      [q.before ?? null, q.status ?? null, q.type ?? null, q.q ? like(q.q) : null, q.limit + 1],
    );
    res.json(pageOf(rows, q.limit));
  });

  router.patch("/leads/:id", async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const { status } = z.object({ status: z.enum(["new", "contacted", "qualified", "enrolled", "closed"]) }).parse(req.body);
    const { rows } = await pool.query("UPDATE leads SET status = $2, updated_at = now() WHERE id = $1 RETURNING id, status", [id, status]);
    if (!rows[0]) return res.status(404).json({ error: "Lead not found" });
    res.json(rows[0]);
  });

  router.get("/conversations", async (req, res) => {
    const q = page.parse(req.query);
    const { rows } = await pool.query(
      `SELECT id, session_key, visitor_name, visitor_phone, first_page, last_page, message_count, lead_saved,
              created_at, updated_at, left(transcript, 220) AS preview
         FROM conversations
        WHERE ($1::bigint IS NULL OR id < $1)
          AND ($2::text IS NULL OR visitor_name ILIKE $2 OR visitor_phone ILIKE $2 OR transcript ILIKE $2)
        ORDER BY id DESC LIMIT $3`,
      [q.before ?? null, q.q ? like(q.q) : null, q.limit + 1],
    );
    res.json(pageOf(rows, q.limit));
  });

  router.get("/conversations/:id", async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const { rows } = await pool.query("SELECT * FROM conversations WHERE id = $1", [id]);
    if (!rows[0]) return res.status(404).json({ error: "Conversation not found" });
    const turns = await pool.query(
      `SELECT id, question, reply, tools, passages, citations, provider, input_tokens, output_tokens, latency_ms, error, created_at
         FROM chat_turns WHERE conversation_id = $1 ORDER BY id`,
      [id],
    );
    const leads = await pool.query("SELECT id, type, status, name, interest, created_at FROM leads WHERE session_key = $1 ORDER BY id", [
      rows[0].session_key,
    ]);
    res.json({ ...rows[0], turns: turns.rows, leads: leads.rows });
  });

  router.get("/feedback", async (req, res) => {
    const q = page.extend({ rating: z.enum(["up", "down"]).optional() }).parse(req.query);
    const { rows } = await pool.query(
      `SELECT id, rating, question, answer, page, created_at FROM feedback
        WHERE ($1::bigint IS NULL OR id < $1) AND ($2::text IS NULL OR rating = $2)
        ORDER BY id DESC LIMIT $3`,
      [q.before ?? null, q.rating ?? null, q.limit + 1],
    );
    res.json(pageOf(rows, q.limit));
  });

  router.get("/events", async (req, res) => {
    const q = page.extend({ event: z.string().max(40).optional() }).parse(req.query);
    const { rows } = await pool.query(
      `SELECT id, event, visitor_id, person, detail, country, device, created_at FROM events
        WHERE ($1::bigint IS NULL OR id < $1) AND ($2::text IS NULL OR event = $2)
        ORDER BY id DESC LIMIT $3`,
      [q.before ?? null, q.event ?? null, q.limit + 1],
    );
    res.json(pageOf(rows, q.limit));
  });

  return router;
}
