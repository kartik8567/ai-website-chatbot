// Admin API: login with httpOnly session cookies, protected routes, keyset pagination, lead status
// updates, conversation detail, and the cross-site write guard.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { ADMIN, createAdmin, resetData, setupApp } from "./helpers.js";

let ctx;
let cookie;
before(async () => {
  ctx = await setupApp({ RATE_LOGIN_PER_15MIN: "5" });
  await resetData(ctx.pool);
  await createAdmin(ctx.pool);
  // 30 leads, 3 conversations with turns, feedback
  for (let i = 1; i <= 30; i++) {
    await ctx.pool.query("INSERT INTO leads (type, name, phone, source, session_key) VALUES ($1, $2, $3, 'seed', $4)", [
      i % 3 === 0 ? "callback" : "contact",
      `Person ${i}`,
      `+91 90000000${String(i).padStart(2, "0")}`,
      `sess-${i}`,
    ]);
  }
  for (let i = 1; i <= 3; i++) {
    const { rows } = await ctx.pool.query(
      "INSERT INTO conversations (session_key, visitor_name, transcript, message_count) VALUES ($1, $2, $3, 2) RETURNING id",
      [`sess-${i}`, `Person ${i}`, `Visitor: question ${i}\n\nBot: answer ${i}`],
    );
    await ctx.pool.query("INSERT INTO chat_turns (conversation_id, question, reply, provider) VALUES ($1, $2, $3, 'mock')", [rows[0].id, `question ${i}`, `answer ${i}`]);
  }
  await ctx.pool.query("INSERT INTO feedback (rating, question, answer) VALUES ('up', 'q1', 'a1'), ('down', 'q2', 'a2')");
});
after(() => ctx.close());

const agent = () => request(ctx.app);
const login = (body) => agent().post("/api/admin/login").set("content-type", "application/json").send(body);

describe("auth", () => {
  test("protected routes need a session", async () => {
    await agent().get("/api/admin/leads").expect(401);
    await agent().get("/api/admin/me").set("cookie", "chatbot_admin=forged").expect(401);
  });

  test("wrong password is 401; bad email is 400", async () => {
    await login({ email: ADMIN.email, password: "nope" }).expect(401);
    await login({ email: "not-an-email", password: "x" }).expect(400);
  });

  test("login sets an httpOnly, SameSite=Strict session cookie (token stored hashed)", async () => {
    const r = await login(ADMIN).expect(200);
    assert.equal(r.body.user.email, ADMIN.email);
    const set = r.headers["set-cookie"][0];
    assert.match(set, /chatbot_admin=/);
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Strict/);
    cookie = set.split(";")[0];
    const token = decodeURIComponent(cookie.split("=")[1]);
    const { rows } = await ctx.pool.query("SELECT count(*)::int AS n FROM admin_sessions WHERE token_hash = $1", [token]);
    assert.equal(rows[0].n, 0, "the raw token is never stored");
    const me = await agent().get("/api/admin/me").set("cookie", cookie).expect(200);
    assert.equal(me.body.user.email, ADMIN.email);
  });

  test("cross-site writes and non-JSON writes are refused", async () => {
    await agent().patch("/api/admin/leads/1").set("cookie", cookie).set("origin", "https://evil.example").send({ status: "contacted" }).expect(403);
    await agent().patch("/api/admin/leads/1").set("cookie", cookie).set("content-type", "text/plain").send("status=contacted").expect(415);
  });
});

describe("data", () => {
  test("overview counts", async () => {
    const r = await agent().get("/api/admin/overview").set("cookie", cookie).expect(200);
    assert.equal(Number(r.body.leads), 30);
    assert.equal(Number(r.body.conversations), 3);
    assert.ok(r.body.kb.chunks >= 150);
  });

  test("leads: keyset pagination walks every row exactly once", async () => {
    const seen = [];
    let cursor = null;
    do {
      const r = await agent().get(`/api/admin/leads?limit=12${cursor ? `&before=${cursor}` : ""}`).set("cookie", cookie).expect(200);
      seen.push(...r.body.items.map((l) => l.id));
      cursor = r.body.nextCursor;
    } while (cursor);
    assert.equal(seen.length, 30);
    assert.equal(new Set(seen).size, 30);
    assert.deepEqual(seen, [...seen].sort((a, b) => b - a));
  });

  test("leads: filters and search; invalid filters are 400", async () => {
    const cb = await agent().get("/api/admin/leads?type=callback&limit=100").set("cookie", cookie).expect(200);
    assert.equal(cb.body.items.length, 10);
    const q = await agent().get("/api/admin/leads?q=Person%2030").set("cookie", cookie).expect(200);
    assert.deepEqual(q.body.items.map((l) => l.name), ["Person 30"]);
    await agent().get("/api/admin/leads?status=bogus").set("cookie", cookie).expect(400);
    await agent().get("/api/admin/leads?limit=1000").set("cookie", cookie).expect(400);
  });

  test("lead status can be updated; unknown lead is 404", async () => {
    const r = await agent().patch("/api/admin/leads/5").set("cookie", cookie).set("origin", "http://localhost:8202").send({ status: "contacted" }).expect(200);
    assert.deepEqual(r.body, { id: 5, status: "contacted" });
    await agent().patch("/api/admin/leads/99999").set("cookie", cookie).send({ status: "contacted" }).expect(404);
    await agent().patch("/api/admin/leads/5").set("cookie", cookie).send({ status: "won" }).expect(400);
    const f = await agent().get("/api/admin/leads?status=contacted").set("cookie", cookie).expect(200);
    assert.deepEqual(f.body.items.map((l) => l.id), [5]);
  });

  test("conversations list and detail with turns and linked leads", async () => {
    const list = await agent().get("/api/admin/conversations").set("cookie", cookie).expect(200);
    assert.equal(list.body.items.length, 3);
    const id = list.body.items[0].id;
    const d = await agent().get(`/api/admin/conversations/${id}`).set("cookie", cookie).expect(200);
    assert.equal(d.body.turns.length, 1);
    assert.equal(d.body.leads.length, 1);
    await agent().get("/api/admin/conversations/424242").set("cookie", cookie).expect(404);
  });

  test("feedback list filters by rating", async () => {
    const r = await agent().get("/api/admin/feedback?rating=down").set("cookie", cookie).expect(200);
    assert.deepEqual(r.body.items.map((f) => f.question), ["q2"]);
  });

  test("events list", async () => {
    await agent().get("/api/admin/events").set("cookie", cookie).expect(200);
  });
});

describe("logout and brute force", () => {
  test("logout destroys the session", async () => {
    await agent().post("/api/admin/logout").set("cookie", cookie).set("content-type", "application/json").send({}).expect(200);
    await agent().get("/api/admin/me").set("cookie", cookie).expect(401);
  });

  test("login attempts are rate limited", async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await login({ email: ADMIN.email, password: "wrong" });
    assert.equal(last.status, 429);
  });
});
