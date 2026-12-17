# AI Website Chatbot

An embeddable AI course-advisor chat widget for an online-course company's website, with the backend it
needs to run in production: a Node.js API, PostgreSQL, a background worker, an admin view, tests, evals and a
deployment guide.

One `<script>` tag adds a chat assistant to any page. It answers questions about courses, fees, batches and
policies from the company's own content (retrieval over a knowledge base), recommends courses with product
cards, captures leads (WhatsApp number, callback requests), hands over to a human, and lets the team see
every lead, conversation and 👍/👎 rating.

The demo brand is **Brightpath Academy**, a fictional online academy. Every brand string, colour, contact,
course and URL comes from [`config/brand.json`](config/brand.json), so the same code runs for any brand.

![Chat widget recommending a course](docs/screenshots/04-recommendation-with-course-cards.png)

- [The problem](#the-problem)
- [Screenshots](#screenshots)
- [Features](#features)
- [Run it locally](#run-it-locally)
- [Architecture](#architecture)
- [Data model](#data-model)
- [Retrieval design](#retrieval-design)
- [Why not serverless](#why-not-serverless)
- [Configuration and branding](#configuration-and-branding)
- [Embed the widget on any website](#embed-the-widget-on-any-website)
- [API reference](#api-reference)
- [Testing](#testing)
- [Eval results](#eval-results)
- [Load test](#load-test)
- [Deploying to AWS](#deploying-to-aws)
- [Roadmap](#roadmap)

## The problem

Online-course companies sell through their website, but most visitors leave with a question unanswered:
*When does the next batch start? Can I pay in EMI? Is this course right for me if I can't code?* A sales team
can't sit on the site 24/7, and generic chat widgets either answer nothing or make things up (wrong prices,
promised discounts, job guarantees).

This assistant answers from the company's own pages and a short list of current facts, quotes only real
prices and public offers, corrects false claims, and gets the visitor's WhatsApp number early so an advisor
can follow up. It's built for a small team: the content team edits markdown or the website, the sales team
works the leads in the admin view, and engineering runs one container image.

This repo is the production rebuild of a system that first ran on serverless functions with a spreadsheet as
its database. The widget (UI, animations, flows) is the same; the backend is now a long-running Node.js
service with PostgreSQL and a worker. [docs/PARITY.md](docs/PARITY.md) lists every screen and feature and
how each was checked.

## Screenshots

| | |
|---|---|
| ![Welcome teaser](docs/screenshots/01-launcher-and-welcome-teaser.png) Proactive welcome teaser | ![Chat open](docs/screenshots/02-chat-open-welcome.png) Chat window with starter chips |
| ![Contact step](docs/screenshots/03-first-answer-then-contact-step.png) First answer, then the contact step | ![Course cards](docs/screenshots/04-recommendation-with-course-cards.png) Recommendation with course cards |
| ![Fees](docs/screenshots/05-fees-answer-and-feedback-buttons.png) Fees answer, 👍/👎 feedback | ![Contact card](docs/screenshots/06-contact-card-and-callback-form.png) Human handover: WhatsApp, call, email, callback form |
| ![Enrol](docs/screenshots/07-enrolment-box.png) Enrolment box | ![Course page](docs/screenshots/08-course-page-greeting.png) Course-page greeting |
| ![Mobile](docs/screenshots/09-mobile.png) Mobile | ![Admin sign in](docs/screenshots/10-admin-sign-in.png) Admin sign-in |
| ![Admin overview](docs/screenshots/11-admin-overview.png) Admin overview | ![Admin leads](docs/screenshots/12-admin-leads.png) Leads with status workflow |
| ![Admin conversation](docs/screenshots/13-admin-conversation.png) Conversation transcript with per-turn tools and passages | ![Admin feedback](docs/screenshots/14-admin-feedback.png) Feedback |

Screenshots are taken from the running Docker stack by `npm run screenshots` (puppeteer-core driving an
installed Edge/Chrome; nothing is downloaded).

## Features

**Widget** (vanilla JS, Shadow DOM, ~50 KB, no framework)
- Animated robot launcher, chat panel, streaming replies with a typing indicator, markdown-lite rendering.
- Proactive teasers: welcome nudge after 8 s (once per visitor), course-page teaser after 20 s, exit intent.
- The first question is free; from the second, a compulsory contact step (name + WhatsApp, per-country
  validation). The number is saved as a lead immediately.
- Product cards (image, price, struck-out price, View / Enrol now), an enrolment box, and a contact card with
  WhatsApp, call, email and a "Request a callback" form.
- 👍/👎 on every reply, conversation kept across page loads, "Start over", "Talk to a human".
- Avoids host-page buttons in the same corner; isolated styles; works on mobile.

**Assistant**
- Claude Haiku via the Anthropic SDK (streaming, prompt caching, low effort), behind a provider interface; a
  deterministic mock is the default without an API key (dev, tests, evals, load tests).
- Retrieval (RAG): hybrid BM25 + vector search (pgvector, HNSW) merged with reciprocal rank fusion, over
  heading-aware chunks with overlap; passages injected into every turn, plus a `search_knowledge` tool.
  Every answer carries citations of the chunks it used (streamed, stored, shown in the admin transcript).
- Embeddings: `bge-small-en-v1.5` run locally with transformers.js (ONNX) inside the container, model baked
  into the image; a deterministic hash embedder for tests. No embedding API calls.
- Tools: `show_products`, `start_enrolment`, `show_contact_options`, `save_lead`.
- Guardrails in the prompt and code: real prices only, public offers only (time-boxed), no job/salary
  promises, false claims corrected, retired courses handled, prompt-injection refusal, off-topic decline,
  Hinglish replies to Hinglish questions, one lead per conversation, test contacts never saved.

**Backend**
- Express 5 API: SSE chat, leads (idempotent), feedback, site events, admin API; zod validation everywhere.
- PostgreSQL 16 + pgvector: SQL migrations, constraints, partial unique indexes, HNSW vector index,
  transactions, keyset pagination.
- Worker process: Postgres job queue (`FOR UPDATE SKIP LOCKED`), retries with back-off, dead jobs,
  de-duplicated schedules. Jobs: lead email (SMTP), signed lead webhook, knowledge-base rebuild, cleanup.
- Knowledge base: markdown import + sitemap crawl, versioned builds, atomic switch, LISTEN/NOTIFY reload.
- Production basics: env validated at startup, helmet, CORS allowlist for embedding sites, Postgres-backed
  rate limits shared by all replicas, pino logs with request ids, `/healthz` + `/readyz`, graceful shutdown
  that lets open chat streams finish, non-root multi-stage Docker image, CI.
- Admin view: sign-in (bcrypt, httpOnly SameSite=Strict session cookie, hashed tokens), overview, leads with
  a status workflow, conversations with per-turn tools/passages/latency, feedback, site events.

## Run it locally

Requirements: Docker. One command:

```bash
docker compose up --build
```

| What | Where |
|---|---|
| Demo site with the widget | http://localhost:8202 |
| A course page (course teaser / greeting) | http://localhost:8202/courses/ai-engineer-course |
| Admin view | http://localhost:8202/admin/ — `admin@brightpath.example` / `brightpath-demo-2027` |
| Outgoing email (Mailpit) | http://localhost:8222 |
| Postgres | `postgres://chatbot:chatbot@localhost:5642/aichatbot` |

The `migrate` service applies migrations, imports and embeds the knowledge base (about 20 s on a laptop CPU;
several minutes in a small Docker VM, first start only) and seeds an admin user plus 42 synthetic
conversations, leads, ratings and events. The mock LLM is used unless you set a key:

```bash
LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=... docker compose up --build
```

Without Docker (Node 24 + a Postgres): `cp .env.example .env`, edit it, then
`npm ci && npm run migrate -- --kb --seed && npm run dev` and `npm run dev:worker`.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Any website"]
    W["widget.js<br/>(Shadow DOM)"]
  end
  subgraph App["API service (Node.js 24, Express 5), N replicas"]
    R["Routes: /api/chat (SSE), /api/lead,<br/>/api/feedback, /api/track, /api/admin/*"]
    C["Chat service<br/>prompt + tools loop"]
    I["Retriever<br/>BM25 (in memory) + vectors,<br/>RRF fusion"]
    E["Embedder<br/>bge-small (ONNX) | hash"]
    P["LLM provider<br/>Anthropic | mock"]
  end
  subgraph Worker["Worker service"]
    J["Job runner<br/>SKIP LOCKED"]
  end
  DB[("PostgreSQL 16 + pgvector<br/>leads, conversations, turns,<br/>kb_builds/kb_chunks (+embeddings),<br/>jobs, rate_limits, users, sessions")]
  SMTP["SMTP (Mailpit / SES)"]
  HOOK["CRM webhook (optional)"]
  SITE["Company website<br/>sitemap.xml"]
  A["Admin view<br/>/admin/"]

  W -- "fetch + SSE" --> R
  A -- "cookie session" --> R
  R --> C --> P
  C --> I
  I --> E
  I -- "k-NN, HNSW" --> DB
  R -- "parameterised SQL" --> DB
  C -- "turns, leads + jobs<br/>(one transaction)" --> DB
  DB -- "NOTIFY kb_updated" --> I
  DB -- "NOTIFY jobs_ready" --> J
  J --> DB
  J --> SMTP
  J --> HOOK
  J -- "kb.rebuild" --> SITE
  P -. "HTTPS" .-> ANTH["Anthropic API"]
```

A chat request: origin check → rate limits (per IP and per conversation) → validation (the contact rule) →
hybrid retrieval for the latest question (BM25 top 20 + pgvector top 20, fused with RRF) → system prompt (cached, byte-stable) + history + a per-request
system message with today's date, page, contact status and the passages → model stream → tool calls
(cards, contact card, lead) → text and UI events streamed to the browser as SSE → citations worked out from
the reply and the chunks it was given, sent as a `{sources}` event → the turn (question, reply, tools, passages,
citations, tokens, latency) and the conversation transcript saved. A lead is written with its
notification job in one transaction (transactional outbox); the worker sends the email/webhook.

Code map:

| Path | What |
|---|---|
| `public/widget.js` | The widget (copied from the original; brand values injected at serve time) |
| `public/admin/` | Admin view (vanilla JS) |
| `src/server.js`, `src/worker.js` | Process entry points (API, worker) |
| `src/http/` | Express app, routes, auth, CORS, rate limiting |
| `src/chat/` | Prompt builder, the chat service (tool loop, guardrails), citations |
| `src/llm/` | Provider interface: Anthropic adapter and the mock |
| `src/retrieval/` | BM25 index, embedders (local ONNX model, hash), pgvector store, hybrid retriever (RRF), live-reloading index |
| `src/kb/` | Markdown import, sitemap crawler, heading-aware chunker, versioned builds with embeddings |
| `src/jobs/` | Job queue, worker loop, job handlers |
| `src/db/` | Pool, migrations (`migrations/*.sql`) |
| `knowledge/` | The demo knowledge base (markdown) and `core-facts.md` (prompt facts) |
| `config/brand.json` | Brand, contacts, colours, courses, offers, webinars, widget texts |

## Data model

```mermaid
erDiagram
  users ||--o{ admin_sessions : has
  kb_builds ||--o{ kb_chunks : contains
  conversations ||--o{ chat_turns : has
  conversations ||--o{ leads : "session_key"
  users { bigint id PK
    text email UK
    text password_hash
    text role }
  admin_sessions { bigint id PK
    text token_hash UK
    timestamptz expires_at }
  kb_builds { bigint id PK
    text source
    bool is_active "one active (partial unique)"
    text embedding_model "who wrote the vectors"
    jsonb stats }
  kb_chunks { bigint id PK
    bigint build_id FK
    text url
    text type "faq|course|page|blog"
    text section "heading path"
    text text
    vector embedding "384-dim, HNSW cosine" }
  conversations { bigint id PK
    text session_key UK
    text visitor_name
    text visitor_phone
    text transcript
    bool lead_saved }
  chat_turns { bigint id PK
    bigint conversation_id FK
    text question
    text reply
    jsonb tools
    jsonb passages
    jsonb citations
    int latency_ms }
  leads { bigint id PK
    text type "chat_lead|student_support|callback|contact"
    text status "new..closed"
    text session_key "one chat_lead per session"
    text idempotency_key UK }
  feedback { bigint id PK
    text rating "up|down" }
  events { bigint id PK
    text event
    text visitor_id
    jsonb person }
  jobs { bigint id PK
    text kind
    jsonb payload
    text status "queued|running|done|dead"
    int attempts
    text dedupe_key UK }
```

`rate_limits` is an UNLOGGED table of fixed-window counters (fast, shared by replicas, not worth WAL).
Every list in the admin API uses keyset pagination on `(created_at DESC, id DESC)` indexes.

## Retrieval design

```mermaid
flowchart LR
  Q["Latest question<br/>(+ previous one for short follow-ups)"] --> B["BM25, in memory<br/>top 20"]
  Q --> EQ["Embed query<br/>bge-small, ONNX, in process"] --> V["pgvector HNSW<br/>cosine, top 20<br/>(active build only)"]
  B --> F["Reciprocal rank fusion<br/>Σ 1 / (60 + rank)"]
  V --> F
  F --> P["≤ 3 chunks per URL, top 6<br/>→ prompt"]
  P --> M["Model answer"] --> C["Citations: chunks whose<br/>distinctive words the answer uses"]
```

- **Chunking (heading-aware, with overlap).** Markdown and crawled HTML keep their heading structure
  (`h1/h2` → `##`, `h3/h4` → `###`). Each chunk records its heading path ("Fees › EMI") as its section,
  and every section's text starts with its own heading. Small consecutive sections are packed together up to
  ~220 words (max 420); a section longer than that is split into windows that overlap by ~50 words, each
  window repeating the heading, so no answer is cut in half at a chunk border. Each FAQ answer is its own
  chunk. Boilerplate that repeats across pages (CTAs, footers) is dropped. Demo KB: 200 chunks.
- **BM25 (kept from the original).** In memory per process: title/section words count three times, synonyms
  at half weight, stemming, type weights (FAQ 1.35, course 1.25, page 1.1, blog 0.8). Exact names, prices and
  exam codes ("PL-300", "EMI") are where it wins; ~0.5 ms per query.
- **Vectors.** Each chunk is embedded as "Title › Section" + text with `bge-small-en-v1.5` (384 dims, int8
  ONNX, run with transformers.js inside the container; the model is downloaded when the image is built, never
  at runtime). Vectors live in `kb_chunks.embedding vector(384)` with an HNSW index (cosine). Queries use the
  bge query instruction. The search runs in a read-only transaction with `hnsw.iterative_scan` so the build
  and type filters still return 20 rows. The embedder is an interface: tests use a deterministic hash
  embedder (feature hashing of words and character trigrams), so CI exercises the whole vector path with no
  model; another model or an embedding API is one class.
- **Fusion.** Reciprocal rank fusion uses only ranks, so BM25 scores (unbounded) and cosine similarities
  (0–1) never need calibrating against each other. Each returned chunk carries its `ranks` in both lists
  for debugging. `RETRIEVAL_MODE=bm25|vector|hybrid` switches modes without a deploy.
- **Failure behaviour.** A build records which embedder wrote its vectors; a query only meets vectors from
  the same model. If the model is missing, the embedder throws, or the build was embedded by another model,
  retrieval logs it and answers from BM25 alone: the chat never fails on retrieval. `migrate --kb`
  re-embeds when the configured embedder changes.
- **Citations.** The model is told not to talk about "sources" (the original widget shows none), so citations
  are attributed after the answer: among the chunks it was given (auto-injected + `search_knowledge`), those
  sharing at least 3 distinctive words with the reply (score ≥ 0.15), or whose URL the reply links, up to 3.
  They are streamed as a `{sources:[...]}` SSE event (the widget ignores unknown events, so its UI is
  unchanged; any custom front end can render them), saved in `chat_turns.citations`, and listed under each
  turn in the admin transcript.
- **Two paths into the prompt.** The top 6 fused passages for the latest question are injected into every
  turn, so most answers need no tool call; the model can still call `search_knowledge` (same hybrid search)
  for a different query.
- **Facts vs content.** Things that change weekly and must never be wrong (batch dates, prices, offers,
  policies, contacts) live in `knowledge/core-facts.md` and `config/brand.json` and go into the cached system
  prompt. Everything else is retrieved. Dates in retrieved passages that are already past are masked, so an old
  crawled page can't announce a batch that has started.
- **Builds.** A build (markdown import and/or sitemap crawl) is chunked and embedded outside the transaction,
  then writes chunks + vectors in one bulk insert and switches the active build in one transaction, then
  `NOTIFY kb_updated`; every API replica reloads its BM25 index within milliseconds (plus a 60-second version
  check in case a LISTEN connection drops). Pages that fail to download keep their chunks from the previous
  build. The last three builds are kept for rollback.

## Why not serverless

The first version ran as serverless functions with a spreadsheet behind an Apps Script webhook. It worked,
and it was cheap. These are the reasons the production version is a long-running service with Postgres:

| Concern | Serverless + sheet | This version |
|---|---|---|
| Streaming chat | Function timeouts and cold starts on the first message | Long-lived process, SSE streams, keep-alive tuned for the load balancer |
| Search index | Rebuilt from a bundled JS file on every cold start; content change = redeploy | Loaded once per process, live-reloaded on `NOTIFY` when a new build is activated |
| Rate limiting | In-memory map per warm instance (easy to bypass) | Shared counters in Postgres across all replicas |
| Data | Spreadsheet rows appended through a webhook, no constraints, no transactions, 30-second script lock | Relational schema, constraints, unique indexes for idempotency, transactions |
| Side effects | Email sent inside the request; a failure loses it | Transactional outbox + worker with retries and dead-lettering |
| Reading data | Platform logs and a sheet | Admin view with search, filters and pagination; per-turn tools, passages and latency |
| Shutdown | Instance frozen mid-stream | Drains open chat streams, fails `/readyz` first so the load balancer stops sending |
| Portability | Tied to one platform's function format | One container image: any container platform, or a VM |

Serverless is still a fine choice for a low-traffic widget; this design is for when the chat is a sales
channel, the data matters, and several replicas must agree.

## Configuration and branding

**Environment** (validated with zod at startup; the process exits with a readable list of problems):
see [`.env.example`](.env.example). The important ones:

| Variable | Default | What |
|---|---|---|
| `DATABASE_URL` | – | Postgres connection string (`DATABASE_POOL_MAX`, `DATABASE_SSL`) |
| `SESSION_SECRET` | – | ≥ 32 chars; production refuses placeholder values |
| `PUBLIC_BASE_URL` | `http://localhost:8202` | Where the API is reachable; sets cookie `Secure` when https |
| `ALLOWED_ORIGINS` | – | Sites allowed to embed the widget: `https://www.example.com,*.example.com` |
| `LLM_PROVIDER` | `anthropic` if a key is set, else `mock` | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_EFFORT` |
| `SMTP_URL` | – (memory mailer) | Lead emails; Mailpit locally, SES/Postmark in production |
| `LEAD_WEBHOOK_URL` / `_SECRET` | – | Optional signed webhook for each new lead (CRM, Slack, Zapier) |
| `KB_SITEMAP_URL`, `KB_REBUILD_INTERVAL_HOURS` | – / 0 | Crawl the website on a schedule (worker) |
| `RATE_*_PER_10MIN` | 40 / 30 / 8 / 30 / 60 | Chat per IP / per conversation, lead, feedback, track |
| `TRUST_PROXY` | `loopback` | Express trust proxy (set to the load balancer hops in production) |
| `RETRIEVAL_MODE` | `hybrid` | `hybrid` (BM25 + vector, RRF), `bm25` or `vector` |
| `EMBEDDER` | `fake` (compose: `local`) | `local` = `EMBEDDING_MODEL` (default `Xenova/bge-small-en-v1.5`) via transformers.js from `EMBEDDING_CACHE_DIR`; `fake` = deterministic hashing |

**Brand** ([`config/brand.json`](config/brand.json), validated at startup): name, bot name, logo, site URL,
contacts (WhatsApp, two phone regions, email), notification email, colours (the widget's whole palette),
font, widget texts (greeting, chips, teasers, launcher tip, enrol button label), course catalogue (handle,
title, price, compare price, URL, enrolment URL, image, one-line description), public offers and webinars
(each with an end time), prompt options (fit guidance, competitor stance, Hinglish). Assets go in
`public/brand/`. The current facts the bot must always know go in `knowledge/core-facts.md`; the rest of
the knowledge base is markdown with front matter in `knowledge/` and/or your sitemap.

To rebrand: edit `config/brand.json`, replace `public/brand/*`, rewrite `knowledge/`, then
`npm run kb:build` (or restart the stack with a fresh volume).

## Embed the widget on any website

```html
<script src="https://chat.your-domain.com/widget.js" defer></script>
```

- Add the site's origin to `ALLOWED_ORIGINS` (requests from other origins get 403).
- The widget calls the API on the same host it was loaded from (`/api/*` next to `widget.js`).
- `data-position="left"` puts it bottom-left.
- To try it on a live site before installing, use the bookmarklet on `/demo.html`, or load `/preview.js`.
- `npm run build:widget` writes `dist/widget.js` (and a content-hashed copy) with the brand baked in, for a CDN.

## API reference

Public (CORS allowlist, rate limited, JSON bodies):

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/chat` | `{messages:[{role,content}], session, page, contact?:{name,phone}, leadSaved?, vid?}` | `text/event-stream` of `{t}` text, `{ui}` cards, `{lead:true}`, `{sources:[{id,title,section,url}]}`, `{error}`, `{done:true}`; `428 {needContact:true}` when a second question has no contact |
| POST | `/api/lead` | `{name, phone, source?:"contact", bestTime?, session?, page?, transcript?, vid?}` + optional `Idempotency-Key` header | `{ok:true}` or `{ok:true, duplicate:true}` |
| POST | `/api/feedback` | `{rating:"up"\|"down", question, answer, page, session}` | `{ok:true}` |
| POST | `/api/track` | `{event:"page_view"\|"enrol_view"\|"enrol_details"\|"form", vid, page?, course?, name?, phone?, email?...}` | `{ok:true}` |
| GET | `/widget.js` | | The widget with the brand config (ETag, cross-origin) |
| GET | `/healthz`, `/readyz` | | Liveness; readiness (database, knowledge index, not draining) |

Admin (session cookie; writes need JSON and same origin):

| Method | Path | What |
|---|---|---|
| POST | `/api/admin/login`, `/api/admin/logout` | Sign in (rate limited) / out |
| GET | `/api/admin/me`, `/api/admin/overview` | Current user; counts, latency, queue, KB build |
| GET | `/api/admin/leads?status=&type=&q=&limit=&before=` | Leads, keyset-paginated (`nextCursor`) |
| PATCH | `/api/admin/leads/:id` | `{status}` |
| GET | `/api/admin/conversations?q=`, `/api/admin/conversations/:id` | List; transcript with turns and leads |
| GET | `/api/admin/feedback?rating=`, `/api/admin/events?event=` | Ratings; site events |

Errors are JSON `{error}`; validation errors are 400 with `issues`; every response has an `x-request-id`.

## Testing

```bash
docker compose up -d postgres     # pgvector/pgvector:pg16; the test database "aichatbot_test" is created on first start
npm ci
npm run lint
npm test
```

79 tests (node:test + Supertest) against a real Postgres (with pgvector), using the mock LLM and the hash
embedder:

- **unit**: BM25 ranking and synonyms, past-date masking, markdown import (the shipped KB must be 150–300
  chunks), chunking, HTML extraction, message cleaning, Hinglish detection, prompt rules, mock model
  decisions, lead classification, back-off, webhook signatures, env validation, origin rules, widget build.
- **api**: health/readiness (including draining), widget.js headers and ETag, pages and security headers,
  SSE chat grounded in the KB, product cards, the 428 contact rule, chat leads + outbox job, one lead per
  conversation, "Eval" contacts never saved, bad input, CORS, per-session rate limits, lead validation and
  idempotency, feedback, site events.
- **admin**: 401s, login cookie flags, hashed tokens, cross-site write blocking, overview, keyset pagination
  walking every row once, filters/search, status updates, conversation detail, logout, login rate limit.
- **jobs**: concurrent claimers never share a job, dedupe keys, retry then dead, stale-job requeue, the
  worker loop end to end, schedules de-duplicated across workers, lead email, signed webhook, cleanup.
- **retrieval**: heading paths, overlapping windows, hash embedder (deterministic, unit length, related
  texts closer), RRF ordering, per-URL caps, 384-dim vectors + HNSW index in the active build, BM25 / vector /
  hybrid all finding the refund policy, type filters on the vector half, fallback to BM25 when the model
  differs or fails, `{sources}` streamed before `done` and stored on the turn, citation scoring.
- **kb**: sitemap index crawl with a retried 503 against a local fixture site, build switch + NOTIFY reload
  of a running index, keeping chunks of failed pages, refusing an empty build.

CI (GitHub Actions) runs lint, tests and the retrieval eval with a Postgres service, then builds the image
and smoke-tests the compose stack.

## Eval results

`npm run eval -- http://localhost:8202` sends 43 scored conversations (facts, retrieval, enrolment, human
handover, guardrails, talking style) to `/api/chat` and checks each answer with must / must-not patterns,
word limits and expected UI cards. Contacts are named "Eval Test", which the server never saves as a lead.

| Run | Result |
|---|---|
| Mock LLM, hybrid retrieval (rules over the real prompt + retrieved passages) | **42/43** — facts 17/17, rag 7/7, enrol 3/3, human 2/3, guard 4/4, style 9/9; median 0.47 s |
| Mock LLM, BM25 only (before the vector half) | 41/43 — rag 6/7 (missed the AWS exam-code question) |

The remaining miss is a limit of the rule-based mock, not of the pipeline: it doesn't treat a name + number
typed into the chat as a contact. The same set
is meant to be run against `LLM_PROVIDER=anthropic` before every prompt change (not run for this repo: no
real API calls were made while building it).

`npm run eval:retrieval` measures retrieval alone (no model) on 50 visitor-style questions over the shipped
knowledge base (200 chunks): 40 everyday questions plus 10 paraphrases that share few words with the KB text
("I want my money returned"). A hit is a top-k chunk matching the expected answer pattern; hit@6 is what gets
injected into the prompt. Same chunker and `Retriever` code as the app, vectors held in memory.

With `bge-small-en-v1.5` (`EMBEDDER=local`; 18 s to embed the KB on a laptop CPU):

| Mode | hit@1 | hit@3 | hit@6 (injected) | MRR | per query |
|---|---|---|---|---|---|
| BM25 | 76.0% | 90.0% | 92.0% | 0.832 | 0.4 ms |
| Vector | **88.0%** | **96.0%** | **100.0%** | **0.927** | 9.1 ms |
| Hybrid (RRF) | 80.0% | 92.0% | 96.0% | 0.865 | 7.6 ms |

With the deterministic hash embedder (what CI runs; it is a test double, not a semantic model):
BM25 0.832 MRR, vector 0.704, hybrid 0.803.

What this says, honestly:
- Dense vectors are what fix paraphrases: BM25 misses "can I join the next one instead" (transfer policy),
  "joining from the US" and "which companies hire your students"; the vector half finds all three.
- On this small set, vector-only beats hybrid: RRF gives BM25's wrong top hits for two price/policy questions
  equal say. Hybrid stays the default because the set is small (50 queries, one hand-written KB) and BM25 is
  the safety net for exact tokens a 384-dim model has never seen (new exam codes, coupon-like course codes,
  prices), and when the model is unavailable. `RETRIEVAL_MODE=vector` is one setting away; the next step is a
  re-ranker over the fused top 20 and a larger labelled set from real chats (see Roadmap) before choosing.

## Load test

`npm run loadtest` runs autocannon against the running stack with the mock LLM (rate limits raised, since one
machine sends everything):

```bash
RATE_CHAT_PER_10MIN=1000000 RATE_CHAT_SESSION_PER_10MIN=1000000 RATE_FEEDBACK_PER_10MIN=1000000 \
  docker compose up -d --build
npm run loadtest
```

Measured on a Windows laptop against the compose stack, inside a Docker VM capped at 2 GB RAM that was shared
with other projects' containers (so read these as a floor, not a ceiling). 20 connections, 15 s per scenario,
mock LLM (streams its reply in ~12 ms chunks), one API replica:

| Scenario | req/s | p50 | p90 | p99 | Requests | Errors |
|---|---|---|---|---|---|---|
| `GET /healthz` | 4,947 | 3 ms | 6 ms | 11 ms | 74,198 | 0 |
| `POST /api/feedback` (validate + rate-limit + insert) | 1,135 | 16 ms | 24 ms | 33 ms | 17,024 | 0 |
| `POST /api/chat`, hybrid retrieval (embed query + pgvector + BM25 + RRF, stream, save turn) | 29 | 549 ms | 1,122 ms | 2,103 ms | 431 | 0 |
| `POST /api/chat`, `RETRIEVAL_MODE=bm25` | 46 | 368 ms | 768 ms | 852 ms | 687 | 0 |

Every chat request is a new conversation: origin check, two rate-limit upserts, retrieval, a full mock model
stream, then the conversation and turn written in a transaction. The query embedding runs on the API's CPU
(ONNX, int8); on a starved 2 GB VM it is the biggest cost, which is why the chat path is CPU-bound here. With
a real model the time per chat is dominated by the LLM (seconds), so one replica holds hundreds of
concurrent SSE streams; scale API replicas on CPU. Pool size, rate limits and the stream drain on shutdown
were unchanged during the test.

## Deploying to AWS

A written guide; nothing here is deployed.

```mermaid
flowchart LR
  U["Visitors' browsers<br/>(any allowed site)"] --> CF["CloudFront<br/>widget.js, fonts, brand assets cached;<br/>/api/* passed through"]
  CF --> ALB["Application Load Balancer<br/>(HTTPS, idle timeout 60 s)"]
  ALB --> API["ECS Fargate service: api<br/>2+ tasks, private subnets"]
  W["ECS Fargate service: worker<br/>1+ tasks"]
  API --> RDS[("RDS PostgreSQL 16<br/>Multi-AZ")]
  W --> RDS
  W --> SES["SES (SMTP)"]
  API --> ANT["Anthropic API<br/>(NAT gateway)"]
  SM["Secrets Manager"] -.-> API
  SM -.-> W
  M["ECS task: migrate<br/>(one-off, per deploy)"] --> RDS
```

1. **Image.** Build once, push to ECR: `docker build -t <acct>.dkr.ecr.<region>.amazonaws.com/ai-chatbot:<git-sha> . && docker push ...`.
   The same image runs the API (`node src/server.js`), the worker (`node src/worker.js`) and migrations
   (`node src/cli/migrate.js --kb`).
2. **Network.** A VPC with public subnets (ALB, NAT gateway) and private subnets (ECS tasks, RDS). Security
   groups: ALB → API on 8202; API/worker → RDS on 5432; nothing else inbound.
3. **Database.** RDS for PostgreSQL 16 (pgvector is a supported extension; the first migration runs
   `CREATE EXTENSION vector` as the master user), Multi-AZ, encrypted, automated backups, in the private subnets.
   `DATABASE_SSL=true`. Size the pool so `(api tasks × DATABASE_POOL_MAX) + worker` stays well under
   `max_connections` (add RDS Proxy if you scale out a lot).
4. **Secrets.** Secrets Manager entries for `DATABASE_URL`, `SESSION_SECRET`, `ANTHROPIC_API_KEY`,
   `SMTP_URL` (SES SMTP credentials), `LEAD_WEBHOOK_SECRET`, injected into the task definitions as `secrets`.
   Plain settings (`PUBLIC_BASE_URL`, `ALLOWED_ORIGINS`, `TRUST_PROXY`, `LOG_LEVEL`) as environment.
5. **Migrations.** Run the `migrate` task (`aws ecs run-task`) before each deploy; it takes an advisory lock,
   so a second copy simply waits. Seed the first admin with `ADMIN_EMAIL`/`ADMIN_PASSWORD` set once.
6. **API service.** ECS Fargate, 2+ tasks (1 vCPU / 2 GB: the embedding model adds ~150 MB of memory and embeds one query in a few ms), behind the ALB with health check
   `/readyz`, deregistration delay ≥ `SHUTDOWN_TIMEOUT_MS` (15 s) so streams finish, stop timeout 30 s. Set
   `TRUST_PROXY` to the number of proxies in front (CloudFront + ALB = 2) so rate limits see the client IP.
   Auto-scale on CPU and ALB request count.
7. **Worker service.** ECS Fargate, 1 task (more is safe: jobs are claimed with SKIP LOCKED and schedules are
   de-duplicated), no load balancer. Set `KB_SITEMAP_URL` and `KB_REBUILD_INTERVAL_HOURS` to keep the
   knowledge base fresh.
8. **CloudFront.** One distribution in front of the ALB at `chat.your-domain.com` (ACM certificate in
   us-east-1). Behaviours: `/widget.js`, `/fonts/*`, `/brand/*` cached (the server sends ETags; or upload
   `npm run build:widget` output to S3 as a second origin with long TTLs on the hashed file); `/api/*` not
   cached, all methods allowed, forward the `Origin` and `Content-Type` headers, origin read timeout 60 s for
   SSE. Optionally AWS WAF rate rules on `/api/*` in front of the app's own limits.
9. **Email.** SES with a verified domain; `SMTP_URL=smtps://user:pass@email-smtp.<region>.amazonaws.com:465`.
10. **Observability.** Logs are JSON (pino) to CloudWatch Logs via the awslogs driver; every line carries the
    request id. Alarms on ALB 5xx, target response time, RDS CPU/connections, and the `jobs_dead` count from
    `/api/admin/overview`.

## Roadmap

- A cross-encoder re-ranker over the fused top 20, and a larger labelled query set from real (anonymised) chats.
- Show the `{sources}` citations in the widget as small links under an answer (behind a brand setting).
- Admin: edit core facts, offers and webinars in the UI (with an audit log) instead of files.
- Multi-tenant: brand per site key, one deployment for several brands.
- Admin roles (viewer vs admin) in the UI, SSO.
- Real-model eval in CI on a nightly schedule with a spending cap; prompt versioning per turn.
- OpenTelemetry traces across API → model → database.
- Export leads to a CRM natively (HubSpot / Zoho) instead of the generic webhook.

## License

MIT © Kartik Kuhar
