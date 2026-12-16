// The job runner: claims due jobs (SKIP LOCKED), runs them with bounded concurrency, retries with back-off,
// wakes instantly on NOTIFY and polls as a fallback. Also enqueues scheduled jobs, de-duplicated per time
// slot, so running several worker replicas never runs a schedule twice.

import { hostname } from "node:os";
import { JOBS_CHANNEL, claim, complete, enqueue, fail } from "./queue.js";

export class Worker {
  constructor({ pool, handlers, logger, concurrency = 4, pollMs = 1000, schedules = [] }) {
    Object.assign(this, { pool, handlers, logger, concurrency, pollMs, schedules });
    this.id = `${hostname()}:${process.pid}`;
    this.inflight = new Set();
    this.running = false;
    this.listener = null;
    this.wake = null;
  }

  async start() {
    this.running = true;
    try {
      this.listener = await this.pool.connect();
      this.listener.on("notification", () => this.wake?.());
      this.listener.on("error", (err) => {
        this.logger.warn({ err }, "job listener lost; polling only");
        this.listener?.release(true);
        this.listener = null;
      });
      await this.listener.query(`LISTEN ${JOBS_CHANNEL}`);
    } catch (err) {
      this.logger.warn({ err }, "LISTEN failed; polling only");
    }
    this.scheduleTimer = setInterval(() => this.enqueueSchedules().catch((err) => this.logger.error({ err }, "schedule failed")), 60_000);
    await this.enqueueSchedules().catch((err) => this.logger.error({ err }, "schedule failed"));
    this.loop = this.run();
    this.logger.info({ worker: this.id, concurrency: this.concurrency }, "worker started");
  }

  /** Each schedule: { kind, everyMs, payload? }. The dedupe key is the time slot. */
  async enqueueSchedules(now = Date.now()) {
    for (const s of this.schedules) {
      const slot = Math.floor(now / s.everyMs);
      await enqueue(this.pool, s.kind, s.payload || {}, { dedupeKey: `${s.kind}:${slot}`, maxAttempts: 3 });
    }
  }

  async run() {
    while (this.running) {
      const free = this.concurrency - this.inflight.size;
      let jobs = [];
      if (free > 0) {
        try {
          jobs = await claim(this.pool, this.id, { limit: free });
        } catch (err) {
          this.logger.error({ err }, "claim failed");
        }
      }
      for (const job of jobs) {
        const p = this.execute(job).finally(() => {
          this.inflight.delete(p);
          this.wake?.();
        });
        this.inflight.add(p);
      }
      if (jobs.length === free && free > 0) continue; // there may be more ready right now
      await new Promise((resolve) => {
        const t = setTimeout(resolve, this.pollMs);
        this.wake = () => (clearTimeout(t), (this.wake = null), resolve());
      });
    }
  }

  async execute(job) {
    const handler = this.handlers[job.kind];
    const log = this.logger.child({ jobId: job.id, kind: job.kind, attempt: job.attempts });
    const t0 = Date.now();
    try {
      if (!handler) throw Object.assign(new Error(`no handler for ${job.kind}`), { permanent: true });
      await handler(job.payload, job);
      await complete(this.pool, job.id);
      log.info({ ms: Date.now() - t0 }, "job done");
    } catch (err) {
      const outcome = await fail(this.pool, err.permanent ? { ...job, attempts: job.max_attempts } : job, err).catch((e) => {
        log.error({ err: e }, "could not record job failure");
        return "unknown";
      });
      log[outcome === "dead" ? "error" : "warn"]({ err, outcome }, "job failed");
    }
  }

  async stop(timeoutMs = 15_000) {
    this.running = false;
    clearInterval(this.scheduleTimer);
    this.wake?.();
    await Promise.race([Promise.allSettled([...this.inflight]), new Promise((r) => setTimeout(r, timeoutMs))]);
    await this.loop?.catch(() => {});
    if (this.listener) {
      await this.listener.query(`UNLISTEN ${JOBS_CHANNEL}`).catch(() => {});
      this.listener.release();
    }
    this.logger.info("worker stopped");
  }
}
