// Background job handlers, run by the worker process.
//   lead.notify          email the team about a new lead (what the old Apps Script did with MailApp)
//   lead.webhook         POST the lead to an outbound webhook (CRM, Zapier, Slack…), HMAC-signed, retried
//   kb.rebuild           re-crawl the sitemap + re-import markdown, then switch the active build
//   maintenance.cleanup  purge old rate-limit windows, expired sessions and finished jobs; requeue stuck jobs

import { createHmac } from "node:crypto";
import { LEAD_TYPE_LABEL } from "../services/leads.js";
import { buildKnowledgeBase } from "../kb/store.js";
import { purgeOldWindows } from "../http/rate-limit.js";
import { purgeExpiredSessions } from "../http/auth.js";
import { requeueStale } from "./queue.js";

const ICON = { callback: "📞", student_support: "🛟", contact: "💬", chat_lead: "🎓" };

async function loadLead(pool, id) {
  const { rows } = await pool.query("SELECT * FROM leads WHERE id = $1", [id]);
  if (!rows[0]) throw Object.assign(new Error(`lead ${id} not found`), { permanent: true });
  return rows[0];
}

export function leadEmail(lead, brand, publicBaseUrl) {
  const label = LEAD_TYPE_LABEL[lead.type];
  const digits = lead.phone.replace(/\D/g, "");
  const subject =
    `${ICON[lead.type]} ${label}: ${lead.name}` + (lead.interest && lead.type === "chat_lead" ? ` — ${lead.interest.slice(0, 80)}` : "");
  const text = [
    `${label} from the website chat assistant`,
    "",
    `Name: ${lead.name}`,
    `WhatsApp / phone: ${lead.phone || "-"}${digits.length >= 10 ? `  (https://wa.me/${digits})` : ""}`,
    `Email: ${lead.email || "-"}`,
    `Interested in: ${lead.interest || "-"}`,
    lead.best_time ? `Best time to call: ${lead.best_time}` : null,
    "",
    "Notes:",
    lead.notes || "-",
    "",
    `Page: ${lead.page ? brand.siteUrl + lead.page : "-"}`,
    `Chat session: ${lead.session_key || "-"}`,
    `Admin: ${publicBaseUrl.replace(/\/$/, "")}/admin/#leads`,
  ]
    .filter((l) => l !== null)
    .join("\n");
  return { subject, text };
}

export function signWebhook(secret, body, timestamp) {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function createHandlers({ pool, env, brand, mailer, logger, embedder, fetchImpl = fetch }) {
  return {
    async "lead.notify"({ leadId }) {
      const lead = await loadLead(pool, leadId);
      const { subject, text } = leadEmail(lead, brand, env.PUBLIC_BASE_URL);
      const info = await mailer.send({ to: brand.notifyEmail, subject, text });
      logger.info({ leadId, messageId: info.id }, "lead email sent");
    },

    async "lead.webhook"({ leadId }) {
      if (!env.LEAD_WEBHOOK_URL) return;
      const lead = await loadLead(pool, leadId);
      const body = JSON.stringify({
        event: "lead.created",
        id: `lead_${lead.id}`,
        lead: {
          id: lead.id, type: lead.type, name: lead.name, phone: lead.phone, email: lead.email, interest: lead.interest,
          bestTime: lead.best_time, notes: lead.notes, page: lead.page, session: lead.session_key, source: lead.source,
          createdAt: lead.created_at,
        },
      });
      const ts = Math.floor(Date.now() / 1000).toString();
      const headers = { "content-type": "application/json", "idempotency-key": `lead_${lead.id}`, "x-webhook-timestamp": ts };
      if (env.LEAD_WEBHOOK_SECRET) headers["x-webhook-signature"] = signWebhook(env.LEAD_WEBHOOK_SECRET, body, ts);
      const res = await fetchImpl(env.LEAD_WEBHOOK_URL, { method: "POST", headers, body, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`webhook responded ${res.status}`);
      logger.info({ leadId, status: res.status }, "lead webhook delivered");
    },

    async "kb.rebuild"() {
      await buildKnowledgeBase(pool, {
        markdownDir: env.KNOWLEDGE_DIR,
        sitemapUrl: env.KB_SITEMAP_URL || undefined,
        brandName: brand.name,
        fetchImpl,
        logger,
        embedder,
      });
    },

    async "maintenance.cleanup"() {
      const windows = await purgeOldWindows(pool);
      const sessions = await purgeExpiredSessions(pool);
      const { rowCount: jobs } = await pool.query("DELETE FROM jobs WHERE status = 'done' AND finished_at < now() - interval '30 days'");
      const requeued = await requeueStale(pool);
      logger.info({ windows, sessions, jobs, requeued }, "cleanup done");
    },
  };
}
