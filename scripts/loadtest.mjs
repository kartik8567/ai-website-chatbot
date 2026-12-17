// Load test with autocannon against a running server that uses the mock LLM.
//
//   node scripts/loadtest.mjs [baseUrl]            default http://localhost:8202
//   LOAD_DURATION=20 LOAD_CONNECTIONS=20 node scripts/loadtest.mjs
//
// The server's rate limits must be raised for this (one IP sends everything), e.g.
//   RATE_CHAT_PER_10MIN=1000000 RATE_CHAT_SESSION_PER_10MIN=1000000 RATE_FEEDBACK_PER_10MIN=1000000
// (docker compose reads them from the shell: `RATE_CHAT_PER_10MIN=1000000 ... docker compose up -d`).
//
// Scenarios:
//   healthz   liveness only: the HTTP stack's ceiling
//   feedback  one validated INSERT per request + the Postgres rate-limit upsert
//   chat      the full chat path: origin check, two rate-limit upserts, BM25 retrieval, prompt build,
//             the mock model streaming its answer over SSE (MOCK_LLM_DELAY_MS per word), the tool loop,
//             and the conversation + turn written to Postgres. Every request is a new conversation.

import autocannon from "autocannon";

const BASE = (process.argv[2] || "http://localhost:8202").replace(/\/$/, "");
const DURATION = Number(process.env.LOAD_DURATION || 15);
const CONNECTIONS = Number(process.env.LOAD_CONNECTIONS || 20);
const ORIGIN = process.env.LOAD_ORIGIN || BASE;

const QUESTIONS = [
  "When does the next AI Engineer batch start?",
  "What are the class timings?",
  "What is your refund policy?",
  "Which tools will I learn in the Data Analyst course?",
  "Are classes live or recorded?",
  "Do you guarantee a job after the course?",
  "Which course should I take to become a data analyst?",
  "Can my company pay and get a GST invoice?",
];

let n = 0;
// Per-request bodies go through autocannon's `requests` array (a top-level setupRequest body is ignored).
const scenarios = {
  healthz: { url: `${BASE}/healthz`, method: "GET" },
  feedback: {
    url: BASE,
    requests: [
      {
        path: "/api/feedback",
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        setupRequest: (req) => ({
          ...req,
          body: JSON.stringify({ rating: n++ % 5 ? "up" : "down", question: "load test", answer: "load test", page: "/", session: `load-fb-${n}` }),
        }),
      },
    ],
  },
  chat: {
    url: BASE,
    requests: [
      {
        path: "/api/chat",
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        setupRequest: (req) => {
          n++;
          return {
            ...req,
            body: JSON.stringify({ messages: [{ role: "user", content: QUESTIONS[n % QUESTIONS.length] }], page: "/", session: `load-${Date.now()}-${n}` }),
          };
        },
      },
    ],
  },
};

const only = (process.env.LOAD_ONLY || "healthz,feedback,chat").split(",");
const rows = [];
for (const name of only) {
  const s = scenarios[name];
  const result = await autocannon({ ...s, connections: CONNECTIONS, duration: DURATION, timeout: 30 });
  const non2xx = result.non2xx + result.errors + result.timeouts;
  rows.push({
    scenario: name,
    "req/s (avg)": Math.round(result.requests.average),
    "p50 ms": result.latency.p50,
    "p90 ms": result.latency.p90,
    "p99 ms": result.latency.p99,
    requests: result.requests.total,
    "errors/non-2xx": non2xx,
  });
  console.log(`${name}: ${Math.round(result.requests.average)} req/s, p50 ${result.latency.p50} ms, p99 ${result.latency.p99} ms, errors ${non2xx}`);
}
console.log(`\n${CONNECTIONS} connections, ${DURATION}s per scenario, against ${BASE}\n`);
console.log("| Scenario | req/s (avg) | p50 ms | p90 ms | p99 ms | Requests | Errors / non-2xx |");
console.log("|---|---|---|---|---|---|---|");
for (const r of rows) console.log(`| ${Object.values(r).join(" | ")} |`);
