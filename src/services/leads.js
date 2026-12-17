// Leads and conversations. A lead row and the jobs that announce it (email to the team, optional outbound
// webhook) are written in one transaction, so a lead is never saved without its notification or vice versa.

import { withTransaction } from "../db/pool.js";
import { enqueue } from "../jobs/queue.js";

export const LEAD_TYPE_LABEL = {
  chat_lead: "Chat lead",
  student_support: "Student support",
  callback: "Callback request",
  contact: "New chat contact",
};

/** Same classification as the old sheet webhook. */
export function leadType({ source, interest }) {
  if (source === "website-chatbot-callback-form") return "callback";
  if (source === "website-chatbot-contact") return "contact";
  if (String(interest || "").trim().toLowerCase() === "support") return "student_support";
  return "chat_lead";
}

/**
 * Saves a lead. Returns { id, duplicate }. A second chat lead for the same conversation, or a retried
 * request with the same idempotency key, is ignored by the database's unique indexes.
 */
export async function saveLead(pool, lead, { webhook = false } = {}) {
  const type = leadType(lead);
  const bestTime = ((lead.notes || "").match(/Best time: ([^|]+)/) || [])[1]?.trim() || lead.bestTime || "";
  return withTransaction(pool, async (db) => {
    const { rows } = await db.query(
      `INSERT INTO leads (type, name, phone, email, interest, best_time, notes, page, session_key, source, visitor_id, ip, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        type,
        lead.name,
        lead.phone || "",
        lead.email || "",
        lead.interest || "",
        bestTime,
        lead.notes || "",
        lead.page || "/",
        lead.session || null,
        lead.source || "website-chatbot",
        lead.visitorId || null,
        lead.ip || null,
        lead.idempotencyKey || null,
      ],
    );
    if (!rows.length) return { id: null, duplicate: true, type };
    const id = rows[0].id;
    await enqueue(db, "lead.notify", { leadId: id }, { dedupeKey: `lead.notify:${id}` });
    if (webhook) await enqueue(db, "lead.webhook", { leadId: id }, { dedupeKey: `lead.webhook:${id}`, maxAttempts: 8 });
    if (lead.session && type === "chat_lead") {
      await db.query("UPDATE conversations SET lead_saved = true WHERE session_key = $1", [lead.session]);
    }
    return { id, duplicate: false, type };
  });
}

/** One row per conversation, overwritten as the chat grows, plus one chat_turns row per request. */
export async function logChatTurn(pool, chat, turn) {
  return withTransaction(pool, async (db) => {
    const { rows } = await db.query(
      `INSERT INTO conversations (session_key, visitor_name, visitor_phone, first_page, last_page, message_count, transcript, lead_saved)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7)
       ON CONFLICT (session_key) DO UPDATE SET
         visitor_name = CASE WHEN EXCLUDED.visitor_name <> '' THEN EXCLUDED.visitor_name ELSE conversations.visitor_name END,
         visitor_phone = CASE WHEN EXCLUDED.visitor_phone <> '' THEN EXCLUDED.visitor_phone ELSE conversations.visitor_phone END,
         last_page = EXCLUDED.last_page,
         message_count = GREATEST(conversations.message_count, EXCLUDED.message_count),
         transcript = EXCLUDED.transcript,
         lead_saved = conversations.lead_saved OR EXCLUDED.lead_saved,
         updated_at = now()
       RETURNING id`,
      [chat.session, chat.name || "", chat.phone || "", chat.page || "/", chat.messages, chat.transcript.slice(0, 45000), !!chat.leadSaved],
    );
    const conversationId = rows[0].id;
    await db.query(
      `INSERT INTO chat_turns (conversation_id, request_id, question, reply, tools, passages, provider,
                               input_tokens, output_tokens, cache_read_tokens, latency_ms, error, citations)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        conversationId,
        turn.requestId || null,
        turn.question.slice(0, 2000),
        turn.reply.slice(0, 8000),
        JSON.stringify(turn.tools || []),
        JSON.stringify(turn.passages || []),
        turn.provider,
        turn.usage?.input_tokens || 0,
        turn.usage?.output_tokens || 0,
        turn.usage?.cache_read_input_tokens || 0,
        turn.latencyMs || 0,
        turn.error || null,
        JSON.stringify(turn.citations || []),
      ],
    );
    return conversationId;
  });
}
