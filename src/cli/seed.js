// Seed data: the first admin user (ADMIN_EMAIL / ADMIN_PASSWORD) and, when SEED_DEMO_DATA=true and the
// tables are empty, realistic synthetic conversations, leads, feedback and site events for the demo brand.
// All people, numbers and messages are generated; none are real.

import { fileURLToPath } from "node:url";
import { z } from "zod";
import { hashPassword } from "../http/auth.js";
import { loadBrand } from "../config/brand.js";

const seedEnv = z.object({
  ADMIN_EMAIL: z.email().optional(),
  ADMIN_PASSWORD: z.string().min(10, "ADMIN_PASSWORD must be at least 10 characters").optional(),
  ADMIN_NAME: z.string().default("Admin"),
  SEED_DEMO_DATA: z.string().default("false").transform((v) => ["1", "true", "yes"].includes(v.toLowerCase())),
});

// Small deterministic PRNG so every fresh demo database looks the same.
function rng(seedValue = 42) {
  let s = seedValue >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const FIRST = ["Aarav", "Diya", "Kabir", "Ishita", "Rohan", "Meher", "Arjun", "Sana", "Vivaan", "Anika", "Nikhil", "Tara",
  "Yash", "Pooja", "Aditya", "Neha", "Siddharth", "Riya", "Karan", "Zoya", "Manav", "Leela", "Omar", "Fatima"];
const LAST = ["Sharma", "Iyer", "Khan", "Patel", "Menon", "Bose", "Gupta", "Reddy", "Das", "Joshi", "Nair", "Kapoor", "Singh", "Rao"];
const BACKGROUNDS = [
  "I'm a BCom graduate working in sales and I have never coded.",
  "I'm a Java developer with 4 years of experience and want to build AI agents.",
  "I work as a data analyst in Excel and want to move into data engineering.",
  "I'm a final-year engineering student.",
  "I'm a manual tester looking to switch to a better-paying tech role.",
  "I'm a school teacher and curious about AI.",
  "I'm back after a two-year career gap and want to restart in tech.",
];

function conversationFor(r, brand) {
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const course = pick(brand.courses.filter((c) => c.kind !== "Add-on"));
  const money = brand.currency.symbol + course.price.toLocaleString(brand.currency.locale);
  const short = course.title.split(/[:(]/)[0].trim();
  const flows = [
    [
      ["user", `What is the fee for the ${short}?`],
      ["assistant", `The **${short}** is ${money} (taxes included), and you can pay in EMI on the enrolment page.`],
      ["user", "When does the next batch start?"],
      ["assistant", `Classes run live on Saturday and Sunday mornings. ${course.about.split(". ").find((s) => /batch/i.test(s)) || "The next batch starts soon."}`],
      ["user", "ok thanks"],
      ["assistant", "Glad to help! Tell me if you'd like the syllabus or the next batch date."],
    ],
    [
      ["user", `${pick(BACKGROUNDS)} Which course should I take?`],
      ["assistant", `I'd start with the **${short}**: ${course.about.split(". ")[0]}.`],
      ["user", "Is there a job guarantee?"],
      ["assistant", "No, there's no job guarantee, and we never promise one. You get resume reviews, mock interviews and introductions to our hiring partners for 6 months."],
    ],
    [
      ["user", `What does the ${short} syllabus cover?`],
      ["assistant", `${course.about}\n\nFull module-by-module list: ${course.url}`],
      ["user", "Can I talk to someone?"],
      ["assistant", "Of course! You can reach our team right here:"],
    ],
    [
      ["user", "I paid yesterday but I still don't have access to the dashboard"],
      ["assistant", "I'm sorry about the trouble, I understand how stressful that is. Our support team can fix access and payment issues quickly; reach them below and they'll sort it out."],
    ],
    [
      ["user", "Are classes live or recorded?"],
      ["assistant", "Classes are live on weekends, and every session is recorded and uploaded to your dashboard within 24 hours."],
      ["user", `Can I enrol in the ${short}?`],
      ["assistant", `Great choice! Here's the **${short}** (${money}). You can finish your enrolment from the button below; EMI and UPI are available there.`],
    ],
  ];
  return { course, short, flow: pick(flows) };
}

export async function seed(pool, env, logger) {
  const s = seedEnv.parse(process.env);
  if (s.ADMIN_EMAIL && s.ADMIN_PASSWORD) {
    const hash = await hashPassword(s.ADMIN_PASSWORD);
    const { rowCount } = await pool.query(
      "INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, 'admin') ON CONFLICT DO NOTHING",
      [s.ADMIN_EMAIL, s.ADMIN_NAME, hash],
    );
    logger.info({ email: s.ADMIN_EMAIL, created: rowCount === 1 }, "admin user");
  } else {
    logger.warn("ADMIN_EMAIL / ADMIN_PASSWORD not set: no admin user created");
  }

  if (!s.SEED_DEMO_DATA) return;
  const { rows } = await pool.query("SELECT (SELECT count(*) FROM conversations) + (SELECT count(*) FROM leads) AS n");
  if (rows[0].n > 0) {
    logger.info("demo data skipped: tables already have rows");
    return;
  }
  const brand = loadBrand(env.BRAND_FILE);
  const r = rng(2027);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const now = Date.now();
  const ago = (maxDays) => new Date(now - Math.floor(r() * maxDays * 86400_000));
  const statuses = ["new", "new", "new", "contacted", "contacted", "qualified", "enrolled", "closed"];
  const pages = ["/", "/courses", ...brand.courses.map((c) => `/courses/${c.handle}`), "/faq", "/webinars"];

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (let i = 0; i < 42; i++) {
      const name = `${pick(FIRST)} ${pick(LAST)}`;
      const phone = `+91 9${String(Math.floor(r() * 1e9)).padStart(9, "0")}`;
      const { course, short, flow } = conversationFor(r, brand);
      const started = ago(21);
      const page = pick(pages);
      const session = `s${started.getTime().toString(36)}${i.toString(36).padStart(3, "0")}`;
      const transcript = flow.map(([role, text]) => `${role === "user" ? "Visitor" : "Bot"}: ${text}`).join("\n\n");
      const leadSaved = flow.length > 2 && r() < 0.7;
      const conv = await client.query(
        `INSERT INTO conversations (session_key, visitor_name, visitor_phone, first_page, last_page, message_count, transcript,
                                    lead_saved, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8::timestamptz, $8::timestamptz + interval '4 minutes') RETURNING id`,
        [session, name, phone, page, flow.length, transcript, leadSaved, started],
      );
      for (let t = 0; t < flow.length; t += 2) {
        await client.query(
          `INSERT INTO chat_turns (conversation_id, question, reply, provider, input_tokens, output_tokens, latency_ms, created_at, passages, tools)
           VALUES ($1, $2, $3, 'mock', $4, $5, $6, $7, '[]', '[]')`,
          [conv.rows[0].id, flow[t][1], flow[t + 1]?.[1] || "", 5200 + Math.floor(r() * 900), 60 + Math.floor(r() * 80),
            900 + Math.floor(r() * 1400), new Date(started.getTime() + t * 60_000)],
        );
      }
      // The compulsory contact step, then sometimes a chat lead or a callback request.
      await client.query(
        `INSERT INTO leads (type, status, name, phone, interest, notes, page, session_key, source, created_at)
         VALUES ('contact', $1, $2, $3, '', $4, $5, $6, 'website-chatbot-contact', $7)`,
        [pick(statuses), name, phone, `Chat: Me: ${flow[0][1].slice(0, 200)}`, page, session, started],
      );
      if (leadSaved) {
        const support = /access/.test(flow[0][1]);
        await client.query(
          `INSERT INTO leads (type, status, name, phone, interest, notes, page, session_key, source, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'website-chatbot', $9)`,
          [support ? "student_support" : "chat_lead", pick(statuses), name, phone, support ? "support" : course.title,
            support ? "Paid but no dashboard access yet." : `Asked about the ${short}; ${flow.length / 2} questions in the chat.`,
            page, session, new Date(started.getTime() + 90_000)],
        );
      }
      if (r() < 0.2) {
        const best = pick(["Morning", "Afternoon", "Evening", "Weekend"]);
        await client.query(
          `INSERT INTO leads (type, status, name, phone, interest, best_time, notes, page, session_key, source, created_at)
           VALUES ('callback', $1, $2, $3, 'callback request', $4, $5, $6, $7, 'website-chatbot-callback-form', $8)`,
          [pick(statuses), name, phone, best, `Best time: ${best}`, page, session, new Date(started.getTime() + 180_000)],
        );
      }
      for (let t = 1; t < flow.length; t += 2) {
        if (r() < 0.45) {
          await client.query(
            "INSERT INTO feedback (rating, question, answer, page, session_key, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
            [r() < 0.82 ? "up" : "down", flow[t - 1][1], flow[t][1], page, session, new Date(started.getTime() + t * 60_000)],
          );
        }
      }
    }
    for (let i = 0; i < 140; i++) {
      const course = pick(brand.courses);
      const event = pick(["page_view", "page_view", "page_view", "enrol_view", "enrol_view", "enrol_details", "form"]);
      const person = event === "form" || event === "enrol_details"
        ? { name: `${pick(FIRST)} ${pick(LAST)}`, email: `learner${i}@mail.example` }
        : {};
      await client.query(
        `INSERT INTO events (event, visitor_id, person, detail, device, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
        [event, `v${Math.floor(r() * 1e8).toString(36)}`, person, { page: `/courses/${course.handle}`, course: course.title },
          r() < 0.62 ? "mobile" : "desktop", ago(14)],
      );
    }
    await client.query("COMMIT");
    logger.info("demo data seeded");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// `npm run seed`
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { loadEnv } = await import("../config/env.js");
  const { createLogger } = await import("../logger.js");
  const { createPool } = await import("../db/pool.js");
  const env = loadEnv();
  const logger = createLogger(env, "seed");
  const pool = createPool(env, logger);
  try {
    await seed(pool, env, logger);
  } finally {
    await pool.end();
  }
}
