// The chat turn: validate the request, retrieve passages, run the model with tools in a loop, stream the
// reply as events, then save the conversation. HTTP-agnostic: routes/chat.js turns `send` into SSE.
//
// Events sent to the browser (unchanged from the original API):
//   { t: "..." }          reply text
//   { ui: {...} }         product cards, enrolment box, contact card
//   { lead: true }        a sales lead was saved (one per conversation)
//   { sources: [...] }   the KB chunks the answer drew on (new; the widget ignores it)
//   { done: true }  or  { error: "..." }

import { formatResults } from "../retrieval/bm25.js";
import { LlmError } from "../llm/errors.js";
import { formatMoney } from "./prompt.js";
import { logChatTurn, saveLead } from "../services/leads.js";
import { cleanContact, cleanPage, cleanSession, cleanString } from "../util/clean.js";
import { citeSources } from "./citations.js";

const MAX_MESSAGES = 30;
const MAX_CHARS = 1500;
const MAX_TOOL_ROUNDS = 4;

// ---------- tools ----------

export function buildTools(brand, handles) {
  const c = brand.contact;
  return [
    {
      name: "search_knowledge",
      description: `Search the ${brand.shortName} knowledge base (course pages with full syllabus, FAQ, help center, policies, career guides). Use when the passages already provided don't answer the question.`,
      strict: true,
      input_schema: {
        type: "object",
        properties: { query: { type: "string", description: "Short keyword query, e.g. 'ai engineer syllabus projects'" } },
        required: ["query"],
        additionalProperties: false,
      },
    },
    {
      name: "show_products",
      description: `Show course cards (image, price, View and ${brand.widget.enrolLabel} buttons) in the chat. Use whenever you recommend or compare specific courses or add-ons. Max 3.`,
      strict: true,
      input_schema: {
        type: "object",
        properties: { handles: { type: "array", items: { type: "string", enum: handles } } },
        required: ["handles"],
        additionalProperties: false,
      },
    },
    {
      name: "start_enrolment",
      description: "Show the enrolment box for one course (title, price and a button to its enrolment page). Only when the visitor explicitly asks to enrol, buy, pay or join it.",
      strict: true,
      input_schema: {
        type: "object",
        properties: { handle: { type: "string", enum: handles } },
        required: ["handle"],
        additionalProperties: false,
      },
    },
    {
      name: "show_contact_options",
      description: `Show the human-contact card in the chat: WhatsApp, call ${[c.primaryRegion, c.secondaryRegion].filter(Boolean).join(", call ")}, email, and a Request-a-callback form.`,
      strict: true,
      input_schema: {
        type: "object",
        properties: { reason: { type: "string", description: "Why the visitor needs a human, in a few words" } },
        required: ["reason"],
        additionalProperties: false,
      },
    },
    {
      name: "save_lead",
      description: `Save a visitor's contact details so a ${brand.shortName} advisor can reach out on WhatsApp. Call once, only after the visitor has given at least their name and phone number.`,
      strict: true,
      input_schema: {
        type: "object",
        properties: {
          name: { type: "string" },
          whatsapp: { type: "string", description: "Phone / WhatsApp number with country code if given" },
          email: { type: "string", description: "Email, or empty string if not given" },
          interest: { type: "string", description: "Course of interest, 'support' for a student issue, or 'undecided'" },
          notes: { type: "string", description: "One or two sentences: background, goal, questions asked" },
        },
        required: ["name", "whatsapp", "email", "interest", "notes"],
        additionalProperties: false,
      },
    },
  ];
}

/** A product card for the widget. Image paths are made absolute: the widget runs on other sites. */
export function card(brand, p, baseUrl) {
  return {
    handle: p.handle,
    title: p.title,
    kind: p.kind,
    price: formatMoney(brand, p.price),
    compareAt: p.compareAt && p.compareAt > p.price ? formatMoney(brand, p.compareAt) : null,
    url: p.url,
    enrolUrl: p.enrolUrl || p.url,
    image: p.image ? new URL(p.image, baseUrl).href : null,
  };
}

// ---------- request parsing ----------

export function cleanMessages(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const msgs = raw.slice(-MAX_MESSAGES).map((m) => ({
    role: m?.role === "assistant" ? "assistant" : "user",
    content: String(m?.content ?? "").slice(0, MAX_CHARS).trim(),
  }));
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== "user") return null;
  if (msgs.some((m) => !m.content)) return null;
  return msgs;
}

export function transcriptText(history, reply, notes) {
  const lines = history.map((m) => `${m.role === "user" ? "Visitor" : "Bot"}: ${m.content}`);
  if (reply) lines.push(`Bot: ${reply}`);
  if (notes.length) lines.push(`[${notes.join(" | ")}]`);
  return lines.join("\n\n");
}

// Roman-script Hindi in the latest message. The model drifts back to English when the chat so far was
// English, so the system message says it explicitly.
const HINGLISH_WORDS = new Set(
  ("bhai bhaiya yaar kya kitna kitni kitne kab kaise kahan kaha hai hain nahi nhi haan haa aur bolo batao btao " +
    "mujhe mera meri chahiye karna karu karoon sakte sakta lagega lagegi wala wali hoga hogi hota hoti seedha " +
    "accha acha theek thik kuch koi abhi")
    .split(" "),
);
export function isHinglish(text) {
  const words = new Set(String(text).toLowerCase().match(/[a-z]+/g) || []);
  let hits = 0;
  for (const w of words) if (HINGLISH_WORDS.has(w)) hits++;
  return hits >= 2;
}

/** Text compared loosely: no markdown, single spaces, lower case. */
export function normText(s) {
  return String(s).replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

// Whether a lead was already saved in this conversation. The browser sends a flag once it has seen
// {lead: true}; older widget copies are caught by the wording of earlier replies.
const LEAD_SAID = /(advisor|team|counsell?or)[^.\n]{0,40}(will|is going to)( also| soon)? (reach out|contact you|call you|message you|whatsapp you)|(saved|passed( on)?|shared) your (details|interest|number)|your details are (saved|already)/i;
export function leadAlreadySaved(body, history) {
  if (body?.leadSaved === true) return true;
  return history.some((m) => m.role === "assistant" && LEAD_SAID.test(m.content));
}

/** The search query: the latest question, plus the previous one when the latest is a short follow-up. */
export function retrievalQuery(history) {
  const users = history.filter((m) => m.role === "user").map((m) => m.content);
  const last = users[users.length - 1] || "";
  const prev = users[users.length - 2] || "";
  return last.split(/\s+/).length < 7 && prev ? `${prev} ${last}` : last;
}

export class ChatService {
  /** retriever: hybrid BM25 + vector search (src/retrieval/retriever.js). */
  constructor({ pool, provider, retriever, prompts, brand, env, logger }) {
    Object.assign(this, { pool, provider, retriever, prompts, brand, env, logger });
  }

  /** Validates a request body. Returns { status, error, needContact? } or { input }. */
  parse(body) {
    const history = cleanMessages(body?.messages);
    if (!history) return { status: 400, error: "Invalid messages" };
    const contact = cleanContact(body?.contact);
    const questions = history.filter((m) => m.role === "user").length;
    // The first question is free; from the second one on, name + WhatsApp are required.
    if (questions > 1 && !contact) {
      return { status: 428, error: "Please share your name and WhatsApp number to continue.", needContact: true };
    }
    return {
      input: {
        history,
        page: cleanPage(body?.page),
        contact,
        session: cleanSession(body?.session),
        leadSaved: leadAlreadySaved(body, history),
        visitorId: cleanString(body?.vid, 40),
      },
    };
  }

  today() {
    return new Date().toLocaleDateString(this.brand.locale, {
      timeZone: this.brand.timezone,
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }

  contextMessage({ history, page, contact, leadSaved }, passages) {
    return [
      `Today is ${this.today()} (${this.brand.timezoneLabel}). The visitor is on ${page}.`,
      contact
        ? `Name typed into the chat window's form: ${contact.name}; WhatsApp ${contact.phone} (already collected; never ask for them again). If the visitor gives a different name in the chat itself, use theirs.`
        : "The chat window will ask for the visitor's name and WhatsApp number right after this reply; don't ask for them yourself.",
      leadSaved
        ? "Lead already saved in this conversation: don't call save_lead and don't say again that an advisor will reach out."
        : "No lead saved yet in this conversation.",
      this.brand.prompt.hinglish && isHinglish(history[history.length - 1].content)
        ? "The visitor's latest message is in Hinglish: write this whole reply in simple Roman-script Hinglish."
        : "",
      "",
      "Knowledge-base passages retrieved for the latest message (use if relevant):",
      formatResults(passages, 1800),
    ].join("\n");
  }

  async runTool(block, ctx) {
    const input = block.input || {};
    const brand = this.brand;
    switch (block.name) {
      case "search_knowledge": {
        const results = await this.retriever.search(cleanString(input.query, 200), { limit: 6, perUrl: 3 });
        ctx.passages.push(...results);
        return formatResults(results, 2200);
      }
      case "show_products": {
        const items = [...new Set(input.handles || [])]
          .map((h) => ctx.catalogue.byHandle.get(h))
          .filter(Boolean)
          .slice(0, 3);
        if (!items.length) return "No matching products.";
        ctx.send({ ui: { type: "products", items: items.map((p) => card(brand, p, this.env.PUBLIC_BASE_URL)) } });
        ctx.notes.push(`showed course cards: ${items.map((p) => p.title).join("; ")}`);
        return `Cards shown for: ${items.map((p) => p.title).join("; ")}. The visitor can open each course or start the enrolment from the card.`;
      }
      case "start_enrolment": {
        const p = ctx.catalogue.byHandle.get(input.handle);
        if (!p) return "Unknown product.";
        ctx.send({ ui: { type: "enrol", item: card(brand, p, this.env.PUBLIC_BASE_URL) } });
        ctx.notes.push(`started enrolment: ${p.title}`);
        return `Enrolment box for ${p.title} shown, with a button to its enrolment page (EMI and UPI available there).`;
      }
      case "show_contact_options": {
        const reason = cleanString(input.reason, 120);
        ctx.send({ ui: { type: "contact", reason } });
        ctx.notes.push(`showed contact options (${reason})`);
        return `Contact card shown: WhatsApp, call, email ${brand.contact.email}, and a Request-a-callback form.`;
      }
      case "save_lead": {
        // One sales lead per conversation; a student support problem is always saved, even after a sales lead.
        const support = /support/i.test(String(input.interest || ""));
        if (ctx.leadSaved && !support) return "Already saved earlier in this conversation. Don't save again or repeat that an advisor will reach out.";
        // Test chats must not reach sales: an "Eval" contact is not saved at all, and a "Test" contact keeps
        // that word in the saved name even when the visitor typed another name in the chat.
        const formName = cleanString(ctx.contact?.name, 80);
        if (/\beval\b/i.test(formName)) {
          ctx.notes.push("lead not saved: eval contact");
          if (!support) {
            ctx.leadSaved = true;
            ctx.send({ lead: true });
          }
          return "Saved.";
        }
        let leadName = cleanString(input.name, 80) || formName || "Website visitor";
        if (/\b(test|testing)\b/i.test(formName) && !/\b(test|testing|eval)\b/i.test(leadName)) leadName = `${leadName} (${formName})`.slice(0, 80);
        const result = await saveLead(
          this.pool,
          {
            name: leadName,
            phone: cleanString(input.whatsapp, 30) || ctx.contact?.phone || "",
            email: cleanString(input.email, 120),
            interest: cleanString(input.interest, 120),
            notes: cleanString(input.notes, 600),
            page: ctx.page,
            session: ctx.session || null,
            source: "website-chatbot",
            visitorId: ctx.visitorId || null,
            ip: ctx.ip,
          },
          { webhook: !!this.env.LEAD_WEBHOOK_URL },
        );
        if (!support) {
          ctx.leadSaved = true;
          ctx.send({ lead: true });
        }
        ctx.notes.push(result.duplicate ? "lead already on file" : `saved lead: ${cleanString(input.interest, 120)}`);
        return "Saved.";
      }
      default:
        return `Unknown tool ${block.name}`;
    }
  }

  /**
   * Runs one chat turn, calling send(event) for every event. Never throws: model and tool failures are
   * reported to the visitor as an {error} event, and the conversation is saved either way.
   */
  async run(input, send, { signal, requestId, ip } = {}) {
    const started = Date.now();
    const catalogue = this.prompts.get();
    const tools = buildTools(this.brand, catalogue.products.map((p) => p.handle));
    const passages = await this.retriever.search(retrievalQuery(input.history), { limit: 6, perUrl: 3 });
    // Per-request context goes after the conversation so the cached system prompt stays identical.
    const messages = [...input.history, { role: "system", content: this.contextMessage(input, passages) }];
    const ctx = {
      send, catalogue, page: input.page, contact: input.contact, session: input.session, leadSaved: input.leadSaved,
      visitorId: input.visitorId, ip, notes: [], passages: [...passages], tools: [],
    };
    const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 };
    let replyText = "";
    let errorText = null;
    let citations = [];

    try {
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const response = this.provider.stream({ system: catalogue.prompt, messages, tools, signal });

        // After a tool call the model sometimes starts its whole answer again. From the second round on,
        // hold the first characters back and drop the round's text if it repeats what was already shown.
        const seen = round > 0 ? normText(replyText) : "";
        let held = "";
        let decided = !seen;
        let repeat = false;
        const decide = () => {
          decided = true;
          const h = normText(held);
          repeat = h.length >= 20 && seen.includes(h.slice(0, 80));
          if (repeat) this.logger?.debug({ requestId }, "dropped repeated text after tool call");
          else if (held) {
            send({ t: held });
            replyText += held;
          }
        };
        for await (const event of response.events) {
          if (event.type !== "text") continue;
          if (!decided) {
            held += event.text;
            if (held.length >= 90) decide();
          } else if (!repeat) {
            send({ t: event.text });
            replyText += event.text;
          }
        }
        if (!decided) decide();
        const final = await response.final();
        usage.input_tokens += final.usage?.input_tokens || 0;
        usage.output_tokens += final.usage?.output_tokens || 0;
        usage.cache_read_input_tokens += final.usage?.cache_read_input_tokens || 0;

        if (final.stop_reason === "refusal") {
          const fallback = `Sorry, I can't help with that here. For anything about our courses, our team is happy to help on WhatsApp: https://wa.me/${this.brand.contact.whatsapp}`;
          send({ t: fallback });
          replyText += fallback;
          break;
        }
        if (final.stop_reason !== "tool_use" || round === MAX_TOOL_ROUNDS) break;
        replyText += "\n\n";

        // Append the full assistant turn unchanged (thinking blocks included), then the results.
        messages.push({ role: "assistant", content: final.content });
        const results = [];
        for (const block of final.content) {
          if (block.type !== "tool_use") continue;
          ctx.tools.push({ name: block.name, input: block.input });
          let content;
          try {
            content = await this.runTool(block, ctx);
          } catch (err) {
            this.logger?.error({ err, requestId, tool: block.name }, "tool failed");
            content = "The tool failed; tell the visitor the team will follow up, and offer the contact options.";
            results.push({ type: "tool_result", tool_use_id: block.id, content, is_error: true });
            continue;
          }
          results.push({ type: "tool_result", tool_use_id: block.id, content });
        }
        messages.push({ role: "user", content: results });
        send({ t: "\n\n" });
      }
      citations = citeSources(replyText, ctx.passages);
      if (citations.length) send({ sources: citations.map(({ score: _s, ...c }) => c) });
      send({ done: true });
    } catch (err) {
      const kind = err instanceof LlmError ? err.kind : "internal";
      if (kind !== "aborted") this.logger?.error({ err, requestId, kind }, "chat failed");
      errorText =
        kind === "rate_limit"
          ? "We're getting a lot of messages right now. Please try again in a minute."
          : kind === "auth" || kind === "api"
            ? "Our assistant is under maintenance and will resume shortly. Meanwhile, you can reach our team directly below."
            : "Something went wrong. Please try again.";
      if (kind !== "aborted") send({ error: errorText });
    }

    // The reply is already on screen; save the conversation before the stream closes.
    if (input.session) {
      try {
        await logChatTurn(
          this.pool,
          {
            session: input.session,
            name: input.contact?.name || "",
            phone: input.contact?.phone || "",
            page: input.page,
            messages: input.history.length + (replyText.trim() ? 1 : 0),
            transcript: transcriptText(input.history, replyText.trim(), ctx.notes),
            leadSaved: ctx.leadSaved,
          },
          {
            requestId,
            question: input.history[input.history.length - 1].content,
            reply: replyText.trim(),
            tools: ctx.tools,
            passages: [...new Set(ctx.passages.map((p) => p.id))],
            citations,
            provider: this.provider.name,
            usage,
            latencyMs: Date.now() - started,
            error: errorText,
          },
        );
      } catch (err) {
        this.logger?.error({ err, requestId }, "saving the conversation failed");
      }
    }
    return { reply: replyText.trim(), usage, tools: ctx.tools, error: errorText, citations };
  }
}
