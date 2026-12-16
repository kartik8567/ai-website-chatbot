// The widget's API: POST /api/chat (SSE), /api/lead, /api/feedback, /api/track.
// Every route: origin allowlist (CORS), Postgres-backed rate limit, JSON body, input cleaning.

import { createHash } from "node:crypto";
import express from "express";
import { publicCors } from "../origins.js";
import { clientIp, rateLimit } from "../rate-limit.js";
import { saveLead } from "../../services/leads.js";
import { INTL_PHONE, cleanId, cleanPage, cleanSession, cleanString, deviceOf } from "../../util/clean.js";

const TEN_MIN = 10 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
// Site events the website can report. "enrol_view"/"enrol_details" are the enrolment-page events
// (who opened it, who started typing their details), "form" is any other site form with a phone or email.
const EVENTS = new Set(["page_view", "enrol_view", "enrol_details", "form"]);

export function publicApi({ pool, env, logger, chat, originAllowed, shutdown }) {
  const router = express.Router();
  const limit = (name, max, opts = {}) => rateLimit(pool, logger, { name, limit: max, windowMs: TEN_MIN, timeoutMs: env.RATE_LIMIT_TIMEOUT_MS, ...opts });

  router.use(publicCors(originAllowed));
  router.use(express.json({ limit: "64kb", type: () => true }));
  router.use((req, res, next) => {
    if (req.method === "POST" && (req.body === null || typeof req.body !== "object" || Array.isArray(req.body))) {
      return res.status(400).json({ error: "Invalid JSON" });
    }
    next();
  });

  // ---------- chat (server-sent events) ----------
  router.post(
    "/chat",
    limit("chat", env.RATE_CHAT_PER_10MIN),
    limit("chat-session", env.RATE_CHAT_SESSION_PER_10MIN, { key: (req) => cleanSession(req.body?.session) || null }),
    async (req, res) => {
      const parsed = chat.parse(req.body);
      if (!parsed.input) {
        return res.status(parsed.status).json({ error: parsed.error, ...(parsed.needContact ? { needContact: true } : {}) });
      }
      res.status(200).set({
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
        connection: "keep-alive",
      });
      res.flushHeaders();

      // Stop the model when the visitor closes the tab; the turn is still saved.
      const abort = new AbortController();
      res.on("close", () => {
        if (!res.writableFinished) abort.abort();
      });
      const send = (obj) => {
        if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(obj)}\n\n`);
      };
      const done = shutdown.track();
      try {
        await chat.run(parsed.input, send, { signal: abort.signal, requestId: req.id, ip: clientIp(req) });
      } finally {
        done();
        res.end();
      }
    },
  );

  // ---------- lead: the compulsory contact step and the "Request a callback" form ----------
  router.post("/lead", limit("lead", env.RATE_LEAD_PER_10MIN), async (req, res) => {
    const b = req.body;
    const name = cleanString(b.name, 80);
    const phone = cleanString(b.phone, 30);
    if (name.length < 2 || !/\d{6,}/.test(phone.replace(/\D/g, ""))) {
      return res.status(400).json({ error: "Please enter your name and a valid phone number." });
    }
    const isContact = b.source === "contact";
    if (isContact && !INTL_PHONE.test(phone)) {
      return res.status(400).json({ error: "Please include the country code with your WhatsApp number." });
    }
    const session = cleanSession(b.session);
    const vid = cleanId(b.vid);
    const ip = clientIp(req);
    const source = isContact ? "website-chatbot-contact" : "website-chatbot-callback-form";
    // Retries of the same submission (double click, flaky network) must not create a second lead.
    const headerKey = cleanString(req.get("idempotency-key"), 100);
    const idempotencyKey = headerKey
      ? `hdr:${headerKey}`
      : session
        ? "auto:" + createHash("sha256").update([source, session, phone.replace(/\D/g, ""), cleanString(b.bestTime, 60)].join("|")).digest("hex")
        : null;
    const result = await saveLead(
      pool,
      {
        name,
        phone,
        email: cleanString(b.email, 120),
        interest: isContact ? "" : "callback request",
        bestTime: cleanString(b.bestTime, 60),
        notes: [
          b.bestTime && `Best time: ${cleanString(b.bestTime, 60)}`,
          b.transcript && `Chat: ${cleanString(b.transcript, 1500)}`,
          vid && `vid ${vid}`,
        ]
          .filter(Boolean)
          .join(" | "),
        page: cleanPage(b.page),
        session: session || null,
        source,
        visitorId: vid || null,
        ip,
        idempotencyKey,
      },
      { webhook: !!env.LEAD_WEBHOOK_URL },
    );
    res.json({ ok: true, ...(result.duplicate ? { duplicate: true } : {}) });
  });

  // ---------- feedback: thumbs up / down on a reply ----------
  router.post("/feedback", limit("feedback", env.RATE_FEEDBACK_PER_10MIN), async (req, res) => {
    const b = req.body;
    const rating = b.rating === "up" ? "up" : b.rating === "down" ? "down" : null;
    if (!rating) return res.status(400).json({ error: "Invalid rating" });
    await pool.query("INSERT INTO feedback (rating, question, answer, page, session_key) VALUES ($1, $2, $3, $4, $5)", [
      rating,
      cleanString(b.question, 500),
      cleanString(b.answer, 1500),
      cleanPage(b.page),
      cleanSession(b.session) || null,
    ]);
    res.json({ ok: true });
  });

  // ---------- track: site events (who reached the enrolment page, other site forms) ----------
  router.post("/track", limit("track", env.RATE_TRACK_PER_10MIN), async (req, res) => {
    const b = req.body;
    const event = String(b.event || "");
    const vid = cleanId(b.vid);
    if (!EVENTS.has(event) || !vid) return res.status(400).json({ error: "Bad request" });
    const phone = cleanString(b.phone, 30);
    const email = cleanString(b.email, 120).toLowerCase();
    const person = {
      name: cleanString(b.name, 80),
      phone: /\d{8,}/.test(phone.replace(/\D/g, "")) ? phone : "",
      email: EMAIL_RE.test(email) ? email : "",
      company: cleanString(b.company, 100),
      city: cleanString(b.city, 60),
      country: cleanString(b.country, 2).toUpperCase(),
    };
    const anything = Object.values(person).some(Boolean);
    if (event === "form" && !person.phone && !person.email) return res.status(400).json({ error: "Need a phone or email" });
    if (event === "enrol_details" && !anything) return res.status(400).json({ error: "Nothing typed" });
    for (const k of Object.keys(person)) if (!person[k]) delete person[k];
    await pool.query(
      `INSERT INTO events (event, visitor_id, link_id, person, detail, ip, country, device)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        event,
        vid,
        cleanId(b.lid) || null,
        person,
        { page: cleanPage(b.page), course: cleanString(b.course, 120) || undefined, total: cleanString(b.total, 40) || undefined },
        clientIp(req),
        cleanString(req.get("cloudfront-viewer-country") || "", 2) || null,
        deviceOf(req.get("user-agent")),
      ],
    );
    res.json({ ok: true });
  });

  return router;
}
