// The Express application: security headers, request ids and logs, the public widget API, the admin API,
// static pages and one central error handler. Built by a factory so tests can create it with their own
// pool and provider.

import { randomUUID } from "node:crypto";
import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { z } from "zod";
import { makeOriginCheck } from "./origins.js";
import { publicApi } from "./routes/public-api.js";
import { adminApi } from "./routes/admin-api.js";
import { siteRoutes } from "./routes/site.js";

/** Counts in-flight streaming requests so shutdown can wait for them. */
export function shutdownTracker() {
  let inflight = 0;
  let draining = false;
  const waiters = new Set();
  return {
    track() {
      inflight++;
      return () => {
        inflight--;
        if (inflight === 0) for (const w of waiters) w();
      };
    },
    get inflight() {
      return inflight;
    },
    get draining() {
      return draining;
    },
    drain(timeoutMs) {
      draining = true;
      if (inflight === 0) return Promise.resolve(true);
      return new Promise((resolve) => {
        const t = setTimeout(() => (waiters.delete(done), resolve(false)), timeoutMs);
        const done = () => (clearTimeout(t), resolve(true));
        waiters.add(done);
      });
    },
  };
}

export function createApp({ env, brand, pool, logger, chat, index, shutdown = shutdownTracker() }) {
  const app = express();
  app.disable("x-powered-by");
  // "true" / "false", a hop count ("2" = CloudFront + ALB), or addresses/subnets ("loopback, 10.0.0.0/8").
  const tp = env.TRUST_PROXY;
  app.set("trust proxy", tp === "true" ? true : tp === "false" ? false : /^\d+$/.test(tp) ? Number(tp) : tp);
  app.locals.shutdown = shutdown;

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const incoming = req.headers["x-request-id"];
        const id = typeof incoming === "string" && /^[\w-]{8,80}$/.test(incoming) ? incoming : randomUUID();
        res.setHeader("x-request-id", id);
        return id;
      },
      customLogLevel: (req, res, err) => (err || res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info"),
      autoLogging: { ignore: (req) => req.url === "/healthz" || req.url === "/readyz" },
      redact: ["req.headers.cookie", "res.headers['set-cookie']"],
      serializers: { req: (req) => ({ id: req.id, method: req.method, url: req.url }) },
    }),
  );

  app.use(
    helmet({
      // widget.js, fonts and brand images are embedded by other sites.
      crossOriginResourcePolicy: { policy: "cross-origin" },
      contentSecurityPolicy: {
        directives: {
          "img-src": ["'self'", "data:", "https:"],
          "connect-src": ["'self'"],
          "script-src": ["'self'"],
        },
      },
    }),
  );

  const originAllowed = makeOriginCheck(env);
  app.use("/api/admin", adminApi({ pool, env, logger, index }));
  app.use("/api", publicApi({ pool, env, logger, chat, originAllowed, shutdown }));

  const ready = async () => {
    if (shutdown.draining) return { ok: false, reason: "shutting down" };
    try {
      await pool.query("SELECT 1");
    } catch {
      return { ok: false, reason: "database unreachable" };
    }
    if (!index.size) return { ok: false, reason: "knowledge base not loaded" };
    return { ok: true, kbVersion: index.version, kbChunks: index.size };
  };
  // (routing is not strict, so "/admin" also matches "/admin/": only redirect the bare path)
  app.get("/admin", (req, res, next) => (req.originalUrl.split("?")[0] === "/admin" ? res.redirect(302, "/admin/") : next()));
  app.use(siteRoutes({ brand, ready }));

  app.use((req, res) => res.status(404).json({ error: "Not found" }));

  // Central error handler: validation errors are 400s, body-parser errors keep their status, the rest are
  // logged with the request id and returned as a generic 500.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) {
      req.log?.error({ err }, "error after response started");
      return res.end();
    }
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: "Invalid request", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    }
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    if (err.type === "entity.too.large") return res.status(413).json({ error: "Request too large" });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.expose ? err.message : "Bad request" });
    req.log?.error({ err }, "unhandled error");
    res.status(500).json({ error: "Something went wrong", requestId: req.id });
  });

  return app;
}
