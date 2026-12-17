# Parity checklist

This repo is the same product as the original course-website chat assistant (an embeddable widget backed by
serverless functions, a Google Apps Script webhook and a Google Sheet). The frontend files were **copied**,
not rewritten; only the backend, the hosting model and the brand data changed.

Each item was checked against the running Docker stack (`docker compose up --build`, mock LLM, seeded data).
"How checked" names the automated test or the manual step used.

Legend: [x] ported and verified · [~] ported with a deliberate, documented difference · [ ] not ported

## 1. Widget: screens and look (public/widget.js, copied; diff is brand/config wiring only)

| | Feature | How checked |
|---|---|---|
| [x] | Shadow-DOM widget, `<course-chat>` custom element, theme CSS can't leak in or out | manual (Edge), screenshots 01–09 |
| [x] | Floating robot launcher: animated SVG robot (float, blinking eyes, glow ring, shadow), hover tip, red "1" badge | screenshot 01 |
| [x] | Robot "hop" animation when opened, close FAB (✕) while open | manual |
| [x] | Chat panel: header with robot avatar, bot name, green "Online · replies instantly", Start over and Minimise buttons | screenshot 02 |
| [x] | Hero (robot orb, title, intro text) on an empty chat; 6 starter chips | screenshot 02 |
| [x] | Message bubbles (user right, bot left with avatar), markdown-lite rendering (bold, links, lists) | screenshots 03–07 |
| [x] | Typing indicator (three dots) and word-by-word streaming of the reply | manual, `test/api.test.js` (SSE) |
| [x] | 👍 / 👎 under each bot reply, sent to the feedback API, button state kept | screenshot 05, `api.test.js` feedback |
| [x] | Composer: auto-growing textarea, Enter to send, Shift+Enter newline, disabled send button when empty/busy | manual |
| [x] | Footer: "AI assistant · can make mistakes" + "Talk to a human →" | screenshot 02 |
| [x] | Conversation saved in localStorage (survives reloads), Start over resets it with a new session id | manual |
| [x] | Error bubble with the contact card when the API fails ("under maintenance… reach our team below") | manual (stopped app container) |
| [x] | Mobile layout (full-height panel, larger touch targets) | screenshot 09 (390×844) |
| [x] | Lifts above a host-page button in the same corner (`avoidFinder`) | manual; selector now `brand.widget.avoidSelector` |
| [x] | Same colours, gradients, font (Sora), radii and shadows | screenshots; colours now come from `brand.colors`, font self-hosted |

## 2. Widget: flows

| | Feature | How checked |
|---|---|---|
| [x] | First question free; from the second, the compulsory contact step ("Before we continue 🙂": name + country code + WhatsApp number) | screenshot 03, `api.test.js` 428 `needContact` |
| [x] | Country-code select with a guessed default (timezone / language), per-country phone validation messages | manual |
| [x] | Contact saved as a "New chat contact" lead; composer unlocks; "✓ Thanks, <name>!" box | `api.test.js` leads, manual |
| [x] | Product cards (image, kind, title, price, struck-out compare price, View + primary button) | screenshot 04, `api.test.js` products |
| [~] | Primary button on the card: was "Add to cart" (Shopify cart API); now "Enrol now" linking to the course's enrolment URL from `config/brand.json` | screenshot 04 |
| [~] | Enrolment box: was "added to cart · checkout" (cart add + theme cart refresh); now "title · price + Enrol now" link (`ui.type` `enrol`; legacy `cart_add` still rendered) | screenshot 07, eval `enrol` |
| [x] | Contact card: WhatsApp (prefilled text), Call (two regions, second optional), Email, "📞 Request a callback" | screenshot 06 |
| [x] | Callback form (name, phone, best time) → "✓ Callback requested" | screenshot 06, `api.test.js` callback + idempotency |
| [x] | "Talk to a human →" opens the contact card without a model call | manual |
| [x] | Proactive teasers: welcome after 8 s (once per visitor), course-page teaser after 20 s, exit-intent on desktop; chips inside teasers; dismiss ✕ | screenshot 01, manual |
| [x] | Course-page greeting (course name from the page title / og:title) | screenshot 08 |
| [x] | Teaser chips that link out (WhatsApp) vs ask a question vs dismiss | manual |
| [x] | Visitor id (`<storageKey>-vid`) sent with chat, lead and track calls | `api.test.js` track |

## 3. Host pages

| | Page | How checked |
|---|---|---|
| [x] | `/` test page (was `index.html`) with the "Try asking" list | screenshot 01 |
| [x] | `demo.html`: bookmarklet to try the widget on any site | manual |
| [x] | `preview.js`: load the widget on the live site for a preview, hide the site's existing chat widget | manual; domain from brand, hides common chat widgets |
| [x] | `privacy.html` (same styling, generic text) | `api.test.js` pages |
| [x] | Course page sample (`/courses/:handle`) to try the course teaser/greeting | screenshot 08 |

## 4. Chat backend (api/chat.js + lib/knowledge.js + lib/search.js)

| | Feature | How checked |
|---|---|---|
| [x] | System prompt: the same rules (answer first, short bubbles, correct false claims, no bait, retired courses, Hinglish, competitor rules, lead rules), catalogue and core facts; branded from config | `unit.test.js` prompt, eval `style`/`guard` |
| [x] | Prompt caching: byte-stable system prompt, per-request context in a mid-conversation system message | code (`src/chat/prompt.js`), cache key test |
| [x] | Public offers and webinars with an end time that leave the prompt by themselves | `unit.test.js` offerText |
| [x] | BM25 retrieval (same K1/B, type weights, title boost, synonyms, stemming, per-URL cap) | `unit.test.js`, `npm run eval:retrieval` |
| [x] | Auto-injected passages for every message + follow-up query expansion | `api.test.js` (passages logged per turn) |
| [x] | Past-date scrubbing in passages | `unit.test.js` scrubPastDates |
| [x] | Tools: `search_knowledge`, `show_products`, `show_contact_options`, `save_lead` | `api.test.js`, eval |
| [~] | `add_to_cart` tool → `start_enrolment` (shows the enrolment box; no cart) | eval `enrol` |
| [x] | Tool loop (max 4 rounds), repeated-text drop after tool rounds, refusal / empty-reply fallback, friendly error texts | code + eval |
| [x] | SSE events `{t}`, `{ui}`, `{lead:true}`, `{done:true}`, `{error}` | `api.test.js` |
| [x] | 428 `needContact` after the first question without a contact | `api.test.js` |
| [x] | One sales lead per conversation (`leadSaved` flag + wording check); support issues always saved | `api.test.js` |
| [x] | "Eval" contacts never saved; "Test" kept in the saved name | `api.test.js` Eval case |
| [x] | Hinglish detection → reply in Roman-script Hinglish | `unit.test.js`, eval `hinglish` |
| [x] | Origin allowlist (403) and rate limits (chat per IP and per session, lead, feedback, track) | `api.test.js` CORS + rate limit |
| [~] | Rate limits were in-memory per serverless instance; now shared in Postgres across replicas, with `RateLimit` and `Retry-After` headers | `api.test.js` |
| [~] | Live product list fetched from the store's products.json → catalogue in `config/brand.json` | `unit.test.js` card |
| [x] | Model: Claude Haiku via the Anthropic SDK with low effort and streaming; behind a provider interface with a deterministic mock used by default | `src/llm/*`, all tests use the mock |

### 4b. Retrieval upgrades (added on request, on top of parity)

| | Feature | How checked |
|---|---|---|
| [x] | BM25 kept as is; vector search added: `kb_chunks.embedding vector(384)` in Postgres (pgvector/pgvector:pg16), HNSW cosine index | `retrieval.test.js` (dims, index, embedding_model) |
| [x] | Hybrid retrieval: BM25 top 20 + vector top 20 merged with reciprocal rank fusion (k = 60), per-URL cap; `RETRIEVAL_MODE` = hybrid / bm25 / vector | `retrieval.test.js` RRF + all three modes, `eval:retrieval` |
| [x] | Pluggable embedder: `bge-small-en-v1.5` via transformers.js (ONNX) in the container, model baked in at image build; deterministic hash embedder for tests | Docker build log, `retrieval.test.js`, eval run inside the container |
| [x] | Fallback to BM25 when the embedder fails or the build was embedded by another model; `migrate --kb` re-embeds when the model changes | `retrieval.test.js` fallback |
| [x] | Heading-aware chunking (heading path as section, heading repeated in each window) with ~50-word overlap for long sections | `retrieval.test.js` chunking |
| [x] | Citations per answer: `{sources}` SSE event (widget ignores it, so its UI is unchanged), `chat_turns.citations`, listed in the admin transcript | `retrieval.test.js` chat citations, admin screenshot 13 |

## 5. Leads, feedback, tracking (api/lead.js, api/feedback.js, api/track.js, apps-script/Code.gs)

| | Feature | How checked |
|---|---|---|
| [x] | `POST /api/lead`: contact step and callback form, same validation messages | `api.test.js` |
| [x] | Lead types: Chat lead, Student support, Callback request, New chat contact (same classification as the sheet webhook) | `unit.test.js` leadType |
| [~] | Sheet "Leads" tab → `leads` table (status workflow new/contacted/qualified/enrolled/closed, editable in admin) | `admin.test.js` |
| [~] | Sheet "Conversations" tab upsert → `conversations` + `chat_turns` (every turn with tools, passages, tokens, latency) | `api.test.js`, admin view |
| [~] | MailApp notification email → `lead.notify` job sent by the worker over SMTP (Mailpit locally), same subject/body layout | `jobs.test.js`, Mailpit UI http://localhost:8222 |
| [~] | Webhook shared-key POST → optional outbound `lead.webhook` job, HMAC-SHA256 signed, idempotency key, retried with back-off | `jobs.test.js` |
| [x] | Script lock against concurrent writes → Postgres transactions + unique indexes (one chat lead per session, idempotency keys) | `api.test.js` idempotency |
| [x] | `POST /api/feedback` 👍/👎 with question, answer, page | `api.test.js` |
| [~] | `POST /api/track`: page view and form events with person details; the checkout events became `enrol_view` / `enrol_details` | `api.test.js` |
| [~] | Reading leads/ratings/errors from platform logs → admin view (login) with Overview, Leads, Conversations, Feedback, Site events | `admin.test.js`, screenshots 10–14 |

## 6. Knowledge base (scripts/build-kb.mjs, knowledge/)

| | Feature | How checked |
|---|---|---|
| [x] | Sitemap crawl (sitemap index recursion, polite concurrency, retries on 429/5xx), main-content extraction, page classification, heading-aware chunking with overlap, boilerplate de-duplication | `kb.test.js` (local fixture site) |
| [~] | Generated `knowledge/chunks.js` committed and redeployed → versioned builds in Postgres (chunks + embeddings), atomic switch, last 3 kept, NOTIFY → every app replica reloads its index | `kb.test.js` |
| [x] | Pages that fail in a crawl keep their previous chunks | `kb.test.js` |
| [~] | Hand-written core facts (`faq.js`) and imported Q&A (`extra-qa.js`) → `knowledge/core-facts.md` (prompt) and markdown files with front matter (retrieval) | `unit.test.js` |
| [x] | Scheduled rebuilds (optional `KB_REBUILD_INTERVAL_HOURS`, run by the worker) | `jobs.test.js` schedules |
| [x] | New synthetic knowledge base for the demo brand: 30 files, 200 chunks (116 FAQ, 42 course, 25 page, 17 blog) | `unit.test.js` |

## 7. Eval

| | Feature | How checked |
|---|---|---|
| [x] | `scripts/eval.mjs`: scored cases (must / mustNot / maxWords / UI card), groups, `EVAL_ONLY`, `EVAL_OUT`, latency summary | run against the stack: 42/43 with the mock (hybrid retrieval) |
| [x] | New `scripts/eval-retrieval.mjs`: hit@k and MRR for BM25, vector and hybrid on 50 labelled queries | bge-small: BM25 MRR 0.832, vector 0.927, hybrid 0.865 (hit@6 92% / 100% / 96%) |

## Not ported, and why

| Feature in the original | Why |
|---|---|
| Shopify cart: add-to-cart via the storefront cart API, reading the cart, refreshing the theme's cart drawer | Payments and the store cart were explicitly removed from this version. The card and box keep their look; the button links to the course's enrolment URL from config. |
| Own checkout page, Razorpay payment links and callbacks, currency conversion (`api/pay/*`, `lib/checkout.js`, `lib/razorpay.js`, `lib/fx.js`) | Out of scope (payments removed); the old checkout was also a demo-only flow. |
| Checkout tracking events (`checkout_view`, `checkout_details`, `checkout_paid`…) | No checkout; replaced by `enrol_view` / `enrol_details` for the enrolment page. |
| Live product list from the store's `products.json` and Shopify Admin lookups | No store; the catalogue lives in `config/brand.json` (one place for every brand string). |
| `KB_PREVIEW_THEME` crawl of an unpublished store theme | Store-specific; the crawler takes any sitemap URL instead. |
| WhatsApp inbox/portal, Instagram dashboard, web-push (`public/wa`, `public/ig`, `api/wa*`, `api/ig.js`, `lib/push.js`) | Separate products, not part of the chat widget (handled in other repos). |
| Tidio Q&A import script | Tool-specific; any Q&A export can be dropped into `knowledge/` as markdown. |
| Real company content: prices, coupons, batch dates, people, phone numbers, emails, Zoom links, hiring partners | Replaced by the fictional "Brightpath Academy" brand and a synthetic knowledge base. |
