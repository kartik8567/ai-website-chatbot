-- Initial schema: admin users and sessions, knowledge base (versioned builds), conversations and turns,
-- leads, feedback, tracking events, a Postgres job queue and rate-limit counters.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------- admin ----------
CREATE TABLE users (
  id            bigserial PRIMARY KEY,
  email         text NOT NULL,
  name          text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'viewer')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE admin_sessions (
  token_hash  text PRIMARY KEY,              -- sha256 of the cookie value; the raw token is never stored
  user_id     bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  ip          text,
  user_agent  text
);
CREATE INDEX admin_sessions_user_idx ON admin_sessions (user_id);
CREATE INDEX admin_sessions_expires_idx ON admin_sessions (expires_at);

-- ---------- knowledge base ----------
-- Each build (sitemap crawl and/or markdown import) writes a full set of chunks; one build is active.
-- Switching builds is one UPDATE in a transaction, so the bot never sees a half-built index.
CREATE TABLE kb_builds (
  id          bigserial PRIMARY KEY,
  source      text NOT NULL,                 -- e.g. 'markdown', 'sitemap+markdown'
  status      text NOT NULL DEFAULT 'building' CHECK (status IN ('building', 'ready', 'failed')),
  is_active   boolean NOT NULL DEFAULT false,
  stats       jsonb NOT NULL DEFAULT '{}'::jsonb,
  error       text,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX kb_builds_one_active ON kb_builds (is_active) WHERE is_active;

CREATE TABLE kb_chunks (
  id        bigserial PRIMARY KEY,
  build_id  bigint NOT NULL REFERENCES kb_builds (id) ON DELETE CASCADE,
  url       text NOT NULL,
  title     text NOT NULL DEFAULT '',
  type      text NOT NULL CHECK (type IN ('faq', 'course', 'page', 'blog')),
  section   text NOT NULL DEFAULT '',
  text      text NOT NULL,
  words     integer NOT NULL CHECK (words > 0),
  ord       integer NOT NULL
);
CREATE INDEX kb_chunks_build_idx ON kb_chunks (build_id, ord);

-- ---------- conversations ----------
CREATE TABLE conversations (
  id             bigserial PRIMARY KEY,
  session_key    text NOT NULL UNIQUE,       -- the widget's random session id
  visitor_name   text NOT NULL DEFAULT '',
  visitor_phone  text NOT NULL DEFAULT '',
  first_page     text NOT NULL DEFAULT '/',
  last_page      text NOT NULL DEFAULT '/',
  message_count  integer NOT NULL DEFAULT 0,
  transcript     text NOT NULL DEFAULT '',
  lead_saved     boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_updated_idx ON conversations (updated_at DESC, id DESC);

-- One row per /api/chat request: what was retrieved, which tools ran, tokens and latency.
CREATE TABLE chat_turns (
  id               bigserial PRIMARY KEY,
  conversation_id  bigint REFERENCES conversations (id) ON DELETE CASCADE,
  request_id       text,
  question         text NOT NULL,
  reply            text NOT NULL DEFAULT '',
  tools            jsonb NOT NULL DEFAULT '[]'::jsonb,
  passages         jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider         text NOT NULL,
  input_tokens     integer NOT NULL DEFAULT 0,
  output_tokens    integer NOT NULL DEFAULT 0,
  cache_read_tokens integer NOT NULL DEFAULT 0,
  latency_ms       integer NOT NULL DEFAULT 0,
  error            text,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_turns_conversation_idx ON chat_turns (conversation_id, id);
CREATE INDEX chat_turns_created_idx ON chat_turns (created_at DESC);

-- ---------- leads ----------
CREATE TABLE leads (
  id               bigserial PRIMARY KEY,
  type             text NOT NULL CHECK (type IN ('chat_lead', 'student_support', 'callback', 'contact')),
  status           text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'qualified', 'enrolled', 'closed')),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  phone            text NOT NULL DEFAULT '',
  email            text NOT NULL DEFAULT '',
  interest         text NOT NULL DEFAULT '',
  best_time        text NOT NULL DEFAULT '',
  notes            text NOT NULL DEFAULT '',
  page             text NOT NULL DEFAULT '/',
  session_key      text,
  source           text NOT NULL,
  visitor_id       text,
  ip               text,
  idempotency_key  text UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leads_created_idx ON leads (created_at DESC, id DESC);
CREATE INDEX leads_status_idx ON leads (status, created_at DESC);
CREATE INDEX leads_session_idx ON leads (session_key);
-- One sales lead per conversation, enforced by the database rather than by prompt wording.
CREATE UNIQUE INDEX leads_one_chat_lead_per_session ON leads (session_key) WHERE type = 'chat_lead';

-- ---------- feedback and events ----------
CREATE TABLE feedback (
  id           bigserial PRIMARY KEY,
  rating       text NOT NULL CHECK (rating IN ('up', 'down')),
  question     text NOT NULL DEFAULT '',
  answer       text NOT NULL DEFAULT '',
  page         text NOT NULL DEFAULT '/',
  session_key  text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feedback_created_idx ON feedback (created_at DESC, id DESC);

CREATE TABLE events (
  id          bigserial PRIMARY KEY,
  event       text NOT NULL,
  visitor_id  text NOT NULL,
  link_id     text,
  person      jsonb NOT NULL DEFAULT '{}'::jsonb,   -- name / phone / email typed on the site, if any
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,   -- page, course, total and other event fields
  ip          text,
  country     text,
  device      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_created_idx ON events (created_at DESC, id DESC);
CREATE INDEX events_visitor_idx ON events (visitor_id, created_at DESC);

-- ---------- job queue ----------
CREATE TABLE jobs (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'dead')),
  run_at        timestamptz NOT NULL DEFAULT now(),
  attempts      integer NOT NULL DEFAULT 0,
  max_attempts  integer NOT NULL DEFAULT 6,
  dedupe_key    text,
  last_error    text,
  locked_by     text,
  locked_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE INDEX jobs_ready_idx ON jobs (run_at, id) WHERE status = 'queued';
CREATE INDEX jobs_running_idx ON jobs (locked_at) WHERE status = 'running';
CREATE UNIQUE INDEX jobs_dedupe_key ON jobs (dedupe_key) WHERE dedupe_key IS NOT NULL;

-- ---------- rate limiting ----------
-- Fixed-window counters shared by every app replica (an in-memory map only protects one instance).
CREATE UNLOGGED TABLE rate_limits (
  bucket        text NOT NULL,
  window_start  timestamptz NOT NULL,
  hits          integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);
CREATE INDEX rate_limits_window_idx ON rate_limits (window_start);
