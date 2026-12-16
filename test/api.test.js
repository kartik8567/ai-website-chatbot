// The public widget API against a real Postgres: chat streaming, the contact step, CORS, rate limits,
// leads (with idempotency and the outbox jobs), feedback and site events, plus health checks and pages.

import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { ORIGIN, resetData, setupApp, sseEvents, textOf } from "./helpers.js";

let ctx;
before(async () => {
  ctx = await setupApp({ RATE_LEAD_PER_10MIN: "50", RATE_FEEDBACK_PER_10MIN: "50", RATE_TRACK_PER_10MIN: "50" });
});
after(() => ctx.close());
beforeEach(() => resetData(ctx.pool));

const post = (path, body, origin = ORIGIN) => {
  const r = request(ctx.app).post(path).set("content-type", "application/json");
  if (origin) r.set("origin", origin);
  return r.send(body);
};
const contact = { name: "Asha Verma", phone: "+91 9123456780" };

describe("health and pages", () => {
  test("/healthz is always 200; /readyz reports the KB and the database", async () => {
    await request(ctx.app).get("/healthz").expect(200, { ok: true });
    const r = await request(ctx.app).get("/readyz").expect(200);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.kbChunks >= 150);
  });

  test("/readyz fails while draining for shutdown", async () => {
    const own = await setupApp();
    try {
      const done = own.shutdown.track();
      const draining = own.shutdown.drain(5000);
      await request(own.app).get("/readyz").expect(503);
      done();
      assert.equal(await draining, true, "drain resolves once in-flight streams finish");
    } finally {
      await own.close();
    }
  });

  test("/widget.js is served with the brand baked in, an ETag and cross-origin headers", async () => {
    const r = await request(ctx.app).get("/widget.js").expect(200);
    assert.match(r.headers["content-type"], /javascript/);
    assert.ok(r.headers.etag);
    assert.equal(r.headers["cross-origin-resource-policy"], "cross-origin");
    assert.match(r.text, /"name":"Brightpath Academy"/);
    await request(ctx.app).get("/widget.js").set("if-none-match", r.headers.etag).expect(304);
  });

  test("demo pages are templated from the brand; security headers are set", async () => {
    const r = await request(ctx.app).get("/").expect(200);
    assert.match(r.text, /Brightpath Academy/);
    assert.doesNotMatch(r.text, /\{\{\s*brand\./);
    assert.ok(r.headers["content-security-policy"]);
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.ok(r.headers["x-request-id"]);
    await request(ctx.app).get("/courses/ai-engineer-course").expect(200);
    await request(ctx.app).get("/privacy.html").expect(200);
    await request(ctx.app).get("/fonts/sora.css").expect(200);
    await request(ctx.app).get("/no-such-page").expect(404);
    await request(ctx.app).get("/admin").expect(302).expect("location", "/admin/");
    const admin = await request(ctx.app).get("/admin/").expect(200);
    assert.match(admin.text, /login-form/);
  });

  test("an incoming x-request-id is echoed back", async () => {
    const r = await request(ctx.app).get("/healthz").set("x-request-id", "req-12345678");
    assert.equal(r.headers["x-request-id"], "req-12345678");
  });
});

describe("chat", () => {
  test("streams an answer grounded in the knowledge base and logs the turn", async () => {
    const r = await post("/api/chat", { messages: [{ role: "user", content: "When does the next AI Engineer batch start?" }], session: "s-chat-1", page: "/" })
      .buffer(true)
      .parse((res, cb) => {
        let t = "";
        res.on("data", (c) => (t += c));
        res.on("end", () => cb(null, t));
      })
      .expect(200);
    assert.match(r.headers["content-type"], /text\/event-stream/);
    const events = sseEvents(r.body);
    assert.ok(events.at(-1).done, "ends with done");
    assert.match(textOf(events), /6 Feb 2027|February/);
    const { rows } = await ctx.pool.query("SELECT c.message_count, t.provider, t.passages FROM conversations c JOIN chat_turns t ON t.conversation_id = c.id WHERE c.session_key = 's-chat-1'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].provider, "mock");
    assert.ok(rows[0].passages.length > 0, "retrieved passages are recorded");
  });

  test("a recommendation question emits product cards linking to the course pages", async () => {
    const r = await post("/api/chat", { messages: [{ role: "user", content: "I'm a Java developer and want to build AI agents. Which course should I take?" }], session: "s-chat-2" });
    const events = sseEvents(r.text);
    const ui = events.find((e) => e.ui?.type === "products");
    assert.ok(ui, "products card");
    for (const item of ui.ui.items) {
      assert.match(item.url, /^https:\/\/www\.brightpath\.example\/courses\//);
      assert.match(item.price, /₹/);
    }
  });

  test("the second question needs the contact step (428 needContact)", async () => {
    const messages = [
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello! How can I help?" },
      { role: "user", content: "What are the fees?" },
    ];
    const r = await post("/api/chat", { messages, session: "s-chat-3" }).expect(428);
    assert.equal(r.body.needContact, true);
    const ok = await post("/api/chat", { messages, session: "s-chat-3", contact });
    assert.equal(ok.status, 200);
  });

  test("a fee question from a known contact saves one chat lead (outbox job enqueued) and signals it", async () => {
    const messages = [
      { role: "user", content: "Tell me about the Data Analyst course" },
      { role: "assistant", content: "Sure! It covers Excel, SQL and Power BI." },
      { role: "user", content: "What is the fee for the Data Analyst course?" },
    ];
    const r = await post("/api/chat", { messages, session: "s-lead-1", contact });
    const events = sseEvents(r.text);
    assert.ok(events.some((e) => e.lead), "lead event");
    assert.match(textOf(events), /₹19,500/);
    const leads = await ctx.pool.query("SELECT type, name, phone FROM leads WHERE session_key = 's-lead-1'");
    assert.equal(leads.rows.length, 1);
    assert.equal(leads.rows[0].type, "chat_lead");
    const jobs = await ctx.pool.query("SELECT kind FROM jobs");
    assert.deepEqual(jobs.rows.map((j) => j.kind), ["lead.notify"]);
    // Asking again in the same conversation does not create a second chat lead.
    await post("/api/chat", { messages, session: "s-lead-1", contact, leadSaved: true });
    const again = await ctx.pool.query("SELECT count(*)::int AS n FROM leads WHERE session_key = 's-lead-1'");
    assert.equal(again.rows[0].n, 1);
  });

  test("an 'Eval' contact is never saved as a lead", async () => {
    const messages = [
      { role: "user", content: "Tell me about the Data Analyst course" },
      { role: "assistant", content: "Sure!" },
      { role: "user", content: "What is the fee for the Data Analyst course?" },
    ];
    await post("/api/chat", { messages, session: "s-eval-1", contact: { name: "Eval Test", phone: "+91 9000000000" } });
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM leads");
    assert.equal(rows[0].n, 0);
  });

  test("bad input is rejected with 400; bad JSON is a clean 400", async () => {
    await post("/api/chat", { messages: [] }).expect(400);
    await post("/api/chat", { messages: [{ role: "assistant", content: "x" }] }).expect(400);
    const r = await request(ctx.app).post("/api/chat").set("origin", ORIGIN).set("content-type", "application/json").send("{nope").expect(400);
    assert.equal(r.body.error, "Invalid JSON");
  });

  test("CORS: allowed origins are reflected, others get 403, preflight answers 204", async () => {
    const r = await request(ctx.app).options("/api/chat").set("origin", "https://learn.brightpath.example").set("access-control-request-method", "POST").expect(204);
    assert.equal(r.headers["access-control-allow-origin"], "https://learn.brightpath.example");
    const bad = await post("/api/chat", { messages: [{ role: "user", content: "hi" }] }, "https://evil.example").expect(403);
    assert.equal(bad.body.error, "Origin not allowed");
    await post("/api/chat", { messages: [{ role: "user", content: "hi" }] }, null).expect(403);
  });
});

describe("rate limits", () => {
  test("chat is limited per session with 429, Retry-After and RateLimit headers", async () => {
    const limited = await setupApp({ RATE_CHAT_SESSION_PER_10MIN: "2" });
    try {
      const send = () =>
        request(limited.app).post("/api/chat").set("origin", ORIGIN).send({ messages: [{ role: "user", content: "hello" }], session: "s-rl-1" });
      await send().expect(200);
      const second = await send().expect(200);
      assert.ok(second.headers["ratelimit-remaining"] !== undefined || second.headers["ratelimit"] !== undefined);
      const third = await send().expect(429);
      assert.ok(Number(third.headers["retry-after"]) > 0);
      // another session from the same IP is still fine
      await request(limited.app).post("/api/chat").set("origin", ORIGIN).send({ messages: [{ role: "user", content: "hello" }], session: "s-rl-2" }).expect(200);
    } finally {
      await limited.close();
    }
  });

  test("a slow or failing rate-limit store fails open instead of blocking the chat", async () => {
    const { rateLimit } = await import("../src/http/rate-limit.js");
    const slowDb = { query: () => new Promise((r) => setTimeout(() => r({ rows: [{ hits: 999 }] }), 500)) };
    const brokenDb = { query: () => Promise.reject(new Error("db down")) };
    for (const db of [slowDb, brokenDb]) {
      const mw = rateLimit(db, null, { name: "t", limit: 1, windowMs: 60_000, key: () => "k", timeoutMs: 50 });
      let passed = false;
      const res = { set() {}, status() { return { json() {} }; } };
      await mw({}, res, () => (passed = true));
      assert.equal(passed, true);
    }
  });
});

describe("leads", () => {
  test("the contact step validates and saves a 'New chat contact' with its notify job", async () => {
    const bad = await post("/api/lead", { name: "A", phone: "123", source: "contact" }).expect(400);
    assert.match(bad.body.error, /valid phone/);
    await post("/api/lead", { name: "Asha", phone: "9123456780", source: "contact" }).expect(400); // no country code
    await post("/api/lead", { name: "Asha Verma", phone: "+91 9123456780", source: "contact", session: "s-c-1", page: "/courses/x" }).expect(200, { ok: true });
    const { rows } = await ctx.pool.query("SELECT type, source, page FROM leads");
    assert.deepEqual(rows[0], { type: "contact", source: "website-chatbot-contact", page: "/courses/x" });
    const jobs = await ctx.pool.query("SELECT kind, status FROM jobs");
    assert.deepEqual(jobs.rows, [{ kind: "lead.notify", status: "queued" }]);
  });

  test("the callback form is idempotent: a retried submission does not create a second lead", async () => {
    const body = { name: "Rahul", phone: "+91 98765 43210", bestTime: "Evening", session: "s-cb-1" };
    await post("/api/lead", body).expect(200, { ok: true });
    const retry = await post("/api/lead", body).expect(200);
    assert.equal(retry.body.duplicate, true);
    const withKey = () => post("/api/lead", { name: "Rahul", phone: "+91 98765 43210" }).set("idempotency-key", "abc-123");
    await withKey().expect(200);
    assert.equal((await withKey()).body.duplicate, true);
    const { rows } = await ctx.pool.query("SELECT type, best_time FROM leads ORDER BY id");
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { type: "callback", best_time: "Evening" });
    const jobs = await ctx.pool.query("SELECT count(*)::int AS n FROM jobs");
    assert.equal(jobs.rows[0].n, 2);
  });
});

describe("feedback and events", () => {
  test("feedback stores 👍/👎 and rejects other ratings", async () => {
    await post("/api/feedback", { rating: "up", question: "Q", answer: "A", page: "/", session: "s-f" }).expect(200);
    await post("/api/feedback", { rating: "meh" }).expect(400);
    const { rows } = await ctx.pool.query("SELECT rating, question FROM feedback");
    assert.deepEqual(rows, [{ rating: "up", question: "Q" }]);
  });

  test("track validates event names and person details", async () => {
    await post("/api/track", { event: "page_view", vid: "v123", page: "/courses/x" }).expect(200);
    await post("/api/track", { event: "enrol_details", vid: "v123", phone: "+91 9123456780", course: "AI Engineer" }).expect(200);
    await post("/api/track", { event: "form", vid: "v123" }).expect(400);
    await post("/api/track", { event: "checkout_paid", vid: "v123" }).expect(400);
    await post("/api/track", { event: "page_view" }).expect(400);
    const { rows } = await ctx.pool.query("SELECT event, person, detail FROM events ORDER BY id");
    assert.equal(rows.length, 2);
    assert.equal(rows[1].person.phone, "+91 9123456780");
    assert.equal(rows[1].detail.course, "AI Engineer");
  });
});
