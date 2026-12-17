// Environment configuration, validated once at startup. A bad or missing value stops the process with a
// readable message instead of failing later on the first request.

import { z } from "zod";

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === "boolean" ? v : ["1", "true", "yes", "on"].includes(v.trim().toLowerCase())));

const list = z
  .string()
  .default("")
  .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean));

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(8202),
    HOST: z.string().default("0.0.0.0"),
    PUBLIC_BASE_URL: z.url().default("http://localhost:8202"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
    DATABASE_SSL: bool.default(false),
    DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).default(10_000),

    // Widget origins allowed to call the public API. "*.example.com" matches subdomains.
    ALLOWED_ORIGINS: list,
    TRUST_PROXY: z.string().default("loopback"),

    SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(12),
    COOKIE_SECURE: bool.optional(),

    LLM_PROVIDER: z.enum(["mock", "anthropic"]).optional(),
    ANTHROPIC_API_KEY: z.string().optional().default(""),
    ANTHROPIC_MODEL: z.string().default("claude-haiku-5-5"),
    ANTHROPIC_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
    MOCK_LLM_DELAY_MS: z.coerce.number().int().min(0).max(1000).default(12),

    RATE_CHAT_PER_10MIN: z.coerce.number().int().min(1).default(40),
    RATE_CHAT_SESSION_PER_10MIN: z.coerce.number().int().min(1).default(30),
    RATE_LEAD_PER_10MIN: z.coerce.number().int().min(1).default(8),
    RATE_FEEDBACK_PER_10MIN: z.coerce.number().int().min(1).default(30),
    RATE_TRACK_PER_10MIN: z.coerce.number().int().min(1).default(60),
    RATE_LOGIN_PER_15MIN: z.coerce.number().int().min(1).default(10),
    // Past this, a slow rate-limit query lets the request through (fail open) instead of stalling the chat.
    RATE_LIMIT_TIMEOUT_MS: z.coerce.number().int().min(50).default(1500),

    SMTP_URL: z.string().optional().default(""),
    LEAD_WEBHOOK_URL: z.string().optional().default(""),
    LEAD_WEBHOOK_SECRET: z.string().optional().default(""),

    // Retrieval: "hybrid" = BM25 + pgvector merged with reciprocal rank fusion; "bm25" or "vector" alone.
    RETRIEVAL_MODE: z.enum(["hybrid", "bm25", "vector"]).default("hybrid"),
    // Embedder: "fake" = deterministic feature hashing (tests, no download); "local" = a small ONNX model run
    // in-process with transformers.js (baked into the Docker image, no network at runtime).
    EMBEDDER: z.enum(["fake", "local"]).default("fake"),
    EMBEDDING_MODEL: z.string().default("Xenova/bge-small-en-v1.5"),
    EMBEDDING_CACHE_DIR: z.string().optional().default(""),
    EMBEDDING_ALLOW_DOWNLOAD: bool.default(false),

    KB_SITEMAP_URL: z.string().optional().default(""),
    KB_REBUILD_INTERVAL_HOURS: z.coerce.number().min(0).default(0),
    WORKER_POLL_MS: z.coerce.number().int().min(50).default(1000),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),

    BRAND_FILE: z.string().default("config/brand.json"),
    KNOWLEDGE_DIR: z.string().default("knowledge"),
  })
  .transform((e) => ({
    ...e,
    LLM_PROVIDER: e.LLM_PROVIDER || (e.ANTHROPIC_API_KEY ? "anthropic" : "mock"),
    COOKIE_SECURE: e.COOKIE_SECURE ?? e.PUBLIC_BASE_URL.startsWith("https://"),
  }))
  .superRefine((e, ctx) => {
    if (e.LLM_PROVIDER === "anthropic" && !e.ANTHROPIC_API_KEY) {
      ctx.addIssue({ code: "custom", path: ["ANTHROPIC_API_KEY"], message: "required when LLM_PROVIDER=anthropic" });
    }
    if (e.NODE_ENV === "production" && /change-me|dev-only/i.test(e.SESSION_SECRET)) {
      ctx.addIssue({ code: "custom", path: ["SESSION_SECRET"], message: "set a real random secret in production" });
    }
    if (e.LEAD_WEBHOOK_URL && !/^https?:\/\//.test(e.LEAD_WEBHOOK_URL)) {
      ctx.addIssue({ code: "custom", path: ["LEAD_WEBHOOK_URL"], message: "must be an http(s) URL" });
    }
  });

export function loadEnv(source = process.env) {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`);
    const err = new Error(`Invalid environment configuration:\n${lines.join("\n")}`);
    err.code = "ENV_INVALID";
    throw err;
  }
  return Object.freeze(parsed.data);
}
