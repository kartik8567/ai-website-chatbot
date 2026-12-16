// The Postgres job queue and the worker: SKIP LOCKED claims, retries with back-off, dead jobs, schedule
// de-duplication, and the lead handlers (email through the mailer interface, signed outbound webhook).

import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupDb, testEnv, resetData } from "./helpers.js";
import { claim, complete, enqueue, fail, requeueStale } from "../src/jobs/queue.js";
import { Worker } from "../src/jobs/worker.js";
import { createHandlers, signWebhook } from "../src/jobs/handlers.js";
import { MemoryMailer } from "../src/mail/mailer.js";
import { saveLead } from "../src/services/leads.js";
import { loadBrand } from "../src/config/brand.js";

let pool;
let logger;
const brand = loadBrand("config/brand.json");
before(async () => ({ pool, logger } = await setupDb()));
after(() => pool.end());
beforeEach(() => resetData(pool));

const waitFor = async (fn, ms = 20000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe("queue", () => {
  test("concurrent claimers never get the same job (FOR UPDATE SKIP LOCKED)", async () => {
    for (let i = 0; i < 40; i++) await enqueue(pool, "noop", { i });
    const results = await Promise.all(Array.from({ length: 8 }, (_, w) => claim(pool, `w${w}`, { limit: 10 })));
    const ids = results.flat().map((j) => j.id);
    assert.equal(ids.length, 40);
    assert.equal(new Set(ids).size, 40);
  });

  test("dedupe keys make enqueue idempotent", async () => {
    const a = await enqueue(pool, "x", {}, { dedupeKey: "k1" });
    const b = await enqueue(pool, "x", {}, { dedupeKey: "k1" });
    assert.ok(a);
    assert.equal(b, null);
  });

  test("a failed job is retried later, then marked dead after max attempts", async () => {
    await enqueue(pool, "flaky", {}, { maxAttempts: 2 });
    let [job] = await claim(pool, "w");
    assert.equal(await fail(pool, job, new Error("boom")), "retry");
    const { rows } = await pool.query("SELECT status, run_at > now() AS later, last_error FROM jobs");
    assert.deepEqual(rows[0], { status: "queued", later: true, last_error: "boom" });
    assert.deepEqual(await claim(pool, "w"), [], "not due yet");
    await pool.query("UPDATE jobs SET run_at = now()");
    [job] = await claim(pool, "w");
    assert.equal(job.attempts, 2);
    assert.equal(await fail(pool, job, new Error("boom again")), "dead");
    await complete(pool, 999999); // completing an unknown id is harmless
  });

  test("jobs stuck in 'running' by a crashed worker are requeued", async () => {
    await enqueue(pool, "stuck", {});
    await claim(pool, "dead-worker");
    await pool.query("UPDATE jobs SET locked_at = now() - interval '1 hour'");
    assert.equal(await requeueStale(pool), 1);
    assert.equal((await claim(pool, "w")).length, 1);
  });
});

describe("worker", () => {
  test("runs jobs, retries failures and dead-letters unknown kinds", async () => {
    let calls = 0;
    const handlers = {
      ok: async () => {},
      flaky: async () => {
        calls++;
        if (calls === 1) throw new Error("first try fails");
      },
    };
    const worker = new Worker({ pool, handlers, logger, pollMs: 50, concurrency: 2 });
    await worker.start();
    try {
      await enqueue(pool, "ok", {});
      await enqueue(pool, "flaky", {});
      await enqueue(pool, "unknown", {});
      await waitFor(async () => (await pool.query("SELECT count(*)::int AS n FROM jobs WHERE status = 'done'")).rows[0].n === 1);
      // make the retry due now
      await waitFor(async () => (await pool.query("UPDATE jobs SET run_at = now() WHERE kind = 'flaky' AND status = 'queued'")).rowCount === 1);
      await waitFor(async () => (await pool.query("SELECT count(*)::int AS n FROM jobs WHERE status = 'done'")).rows[0].n === 2);
      const dead = await pool.query("SELECT kind, last_error FROM jobs WHERE status = 'dead'");
      assert.equal(dead.rows[0].kind, "unknown");
      assert.match(dead.rows[0].last_error, /no handler/);
      assert.equal(calls, 2);
    } finally {
      await worker.stop();
    }
  });

  test("schedules are enqueued once per time slot, however many workers run", async () => {
    const schedules = [{ kind: "maintenance.cleanup", everyMs: 60 * 60 * 1000 }];
    const a = new Worker({ pool, handlers: {}, logger, schedules });
    const b = new Worker({ pool, handlers: {}, logger, schedules });
    const now = Date.now();
    await a.enqueueSchedules(now);
    await b.enqueueSchedules(now);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM jobs WHERE kind = 'maintenance.cleanup'");
    assert.equal(rows[0].n, 1);
  });
});

describe("lead handlers", () => {
  test("a saved lead's notify job emails the team through the mailer interface", async () => {
    const mailer = new MemoryMailer();
    const env = testEnv();
    const handlers = createHandlers({ pool, env, brand, mailer, logger });
    const { id } = await saveLead(pool, { name: "Kiran", phone: "+91 9988776655", source: "website-chatbot-callback-form", bestTime: "Morning", session: "s1" });
    const [job] = await claim(pool, "w");
    assert.equal(job.kind, "lead.notify");
    await handlers[job.kind](job.payload, job);
    assert.equal(mailer.sent.length, 1);
    assert.equal(mailer.sent[0].to, brand.notifyEmail);
    assert.match(mailer.sent[0].subject, /Callback request: Kiran/);
    assert.match(mailer.sent[0].text, new RegExp(`/admin/#leads`));
    assert.ok(id);
  });

  test("the outbound webhook is signed and carries an idempotency key; non-2xx throws for retry", async () => {
    const received = [];
    let status = 200;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push({ headers: req.headers, body });
        res.writeHead(status).end();
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${server.address().port}/hook`;
    try {
      const env = testEnv({ LEAD_WEBHOOK_URL: url, LEAD_WEBHOOK_SECRET: "whsec_test" });
      const handlers = createHandlers({ pool, env, brand, mailer: new MemoryMailer(), logger });
      const { id } = await saveLead(pool, { name: "Meena", phone: "+91 9000011111", source: "website-chatbot-contact" }, { webhook: true });
      const kinds = (await pool.query("SELECT kind FROM jobs ORDER BY id")).rows.map((r) => r.kind);
      assert.deepEqual(kinds, ["lead.notify", "lead.webhook"]);
      await handlers["lead.webhook"]({ leadId: id });
      const { headers, body } = received[0];
      assert.equal(headers["idempotency-key"], `lead_${id}`);
      assert.equal(headers["x-webhook-signature"], signWebhook("whsec_test", body, headers["x-webhook-timestamp"]));
      assert.equal(JSON.parse(body).lead.type, "contact");
      status = 502;
      await assert.rejects(handlers["lead.webhook"]({ leadId: id }), /502/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  test("a missing lead is a permanent failure (no pointless retries)", async () => {
    const handlers = createHandlers({ pool, env: testEnv(), brand, mailer: new MemoryMailer(), logger });
    await assert.rejects(handlers["lead.notify"]({ leadId: 123456 }), (e) => e.permanent === true);
  });

  test("cleanup purges expired sessions and old rate-limit windows", async () => {
    const handlers = createHandlers({ pool, env: testEnv(), brand, mailer: new MemoryMailer(), logger });
    await pool.query("INSERT INTO rate_limits (bucket, window_start, hits) VALUES ('x', now() - interval '2 days', 3)");
    await handlers["maintenance.cleanup"]();
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM rate_limits");
    assert.equal(rows[0].n, 0);
  });
});
