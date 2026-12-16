// A deterministic stand-in for the LLM, used by default in development, tests, evals and load tests.
//
// It reads exactly what the real model would receive (the system prompt with the catalogue and public
// offers, the conversation, and the per-request system message with retrieved passages) and answers with
// simple rules: it picks the most relevant sentences from the retrieved passages, quotes catalogue prices,
// and calls the same tools (show_products, start_enrolment, show_contact_options, save_lead). Replies stream
// word by word like the real API. It is not a language model; it exists so the whole pipeline (retrieval,
// tools, streaming, lead capture, storage) runs end to end with no API key and no cost.

import { tokenize } from "../retrieval/bm25.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function textOf(content) {
  if (typeof content === "string") return content;
  return (content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
}

function parseCatalogue(system) {
  const products = [];
  for (const block of system.split(/\n### /).slice(1)) {
    const title = block.split("\n")[0].trim();
    const handle = (block.match(/- handle: (\S+)/) || [])[1];
    const price = (block.match(/- Price: (\S+)/) || [])[1];
    const kind = (block.match(/- Type: (.+)/) || [])[1] || "Course";
    const url = (block.match(/- Course page: (\S+)/) || [])[1];
    const about = (block.match(/- About: (.+)/) || [])[1] || "";
    if (!handle) continue;
    const name = title.split(/[:(]/)[0].replace(/\b(program|course)\b/gi, "").replace(/\s+/g, " ").trim();
    products.push({ title, handle, price, kind, url, about, name, key: name.toLowerCase() });
  }
  return products;
}

// Generic tech words that point at a course name (matched against the catalogue's own names).
const HINTS = [
  [/\b(machine learning|ml engineer|mlops|deep learning)\b/i, "machine learning"],
  [/\b(gen ?ai|generative|llm app)\b/i, "generative"],
  [/\b(ai engineer|ai agents?|aie|rag)\b/i, "ai engineer"],
  [/\b(data analyst|power ?bi|excel|dashboard)\b/i, "data analyst"],
  [/\b(data engineer|spark|airflow|dbt|pipelines?)\b/i, "data engineer"],
  [/\b(cloud|devops|aws|kubernetes|docker|terraform)\b/i, "cloud"],
  [/\b(full[- ]?stack|web dev|react|node)\b/i, "full-stack"],
  [/\b(python foundations|learn python|python basics)\b/i, "python"],
  [/\b(interview|mock interview|resume)\b/i, "interview"],
  [/\bsql bootcamp\b/i, "sql"],
];

function matchCourses(text, products) {
  const lower = text.toLowerCase();
  const hits = [];
  for (const p of products) if (lower.includes(p.key)) hits.push(p);
  for (const [re, word] of HINTS) {
    if (!re.test(text)) continue;
    const p = products.find((x) => x.key.includes(word));
    if (p && !hits.includes(p)) hits.push(p);
  }
  return hits;
}

function parseContext(messages) {
  const sys = [...messages].reverse().find((m) => m.role === "system");
  const ctx = sys ? textOf(sys.content) : "";
  const contact = ctx.match(/Name typed into the chat window's form: ([^;]+); WhatsApp ([^ ]+ [^ (]+)/);
  const passages = [];
  const block = ctx.split("Knowledge-base passages retrieved for the latest message (use if relevant):\n")[1] || "";
  for (const part of block.split(/\n\n(?=\[\d+\] )/)) {
    const m = part.match(/^\[\d+\] (.*)\nSource: (\S+)\n([\s\S]*)$/);
    if (m) passages.push({ where: m[1], url: m[2], text: m[3] });
  }
  return {
    contact: contact ? { name: contact[1].trim(), phone: contact[2].trim() } : null,
    leadSaved: /Lead already saved/.test(ctx),
    hinglish: /in Hinglish/.test(ctx),
    passages,
  };
}

/** The 1–2 passage sentences that share the most words with the question. */
function bestSentences(question, passages, maxWords = 70) {
  const q = new Set(tokenize(question));
  const wantsNumber = /\b(fee|fees|price|cost|how much|kitn|when|date|start|batch|weeks?|hours?|duration|long)\b/i.test(question);
  const cands = [];
  passages.slice(0, 4).forEach((p, pi) => {
    const units = p.text
      .replace(/\[past date\]/g, "")
      .split(/\n+|(?<=[.!?])\s+(?=[A-Z])/)
      .map((s) => s.replace(/^[-•]\s*/, "").trim())
      .filter((s) => s.split(/\s+/).length >= 5 && !/:$/.test(s));
    units.forEach((s, si) => {
      const toks = new Set(tokenize(s));
      let score = 0;
      for (const t of q) if (toks.has(t)) score += 1;
      if (wantsNumber && /\d/.test(s)) score += 0.75;
      score -= pi * 0.35 + si * 0.02;
      cands.push({ s, score, pi, si });
    });
  });
  cands.sort((a, b) => b.score - a.score);
  const picked = [];
  let total = 0;
  for (const c of cands) {
    if (c.score < 0.9 || picked.length >= 2) break;
    const n = c.s.split(/\s+/).length;
    if (picked.length && total + n > maxWords) continue;
    picked.push(c);
    total += n;
  }
  return picked.sort((a, b) => a.pi - b.pi || a.si - b.si).map((c) => (/[.!?]$/.test(c.s) ? c.s : c.s + "."));
}

let toolSeq = 0;
const toolUse = (name, input) => ({ type: "tool_use", id: `toolu_mock_${++toolSeq}`, name, input });

export function decide({ system, messages }) {
  const products = parseCatalogue(system);
  const brand = (system.match(/Speak as the (.+?) team's advisor/) || [])[1] || "our";
  const { contact, leadSaved, hinglish, passages } = parseContext(messages);
  const lastUserIdx = messages.findLastIndex((m) => m.role === "user");
  const last = messages[lastUserIdx];

  // ---- after tool results: one short follow-up line at most ----
  if (Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result")) {
    const prev = messages[lastUserIdx - 1];
    const calls = (prev?.content || []).filter((b) => b.type === "tool_use");
    const saved = last.content.some((b) => b.type === "tool_result" && /^Saved/.test(String(b.content)));
    if (calls.some((c) => c.name === "save_lead") && saved && !calls.some((c) => /support/i.test(c.input?.interest || ""))) {
      return { text: hinglish ? "Hamare advisor aapko jaldi WhatsApp par contact karenge." : "An advisor will also reach out on WhatsApp to help you with the next steps.", tools: [] };
    }
    return { text: "", tools: [] };
  }

  const q = textOf(last?.content || "").trim();
  const prevUser = messages.slice(0, lastUserIdx).reverse().find((m) => m.role === "user" && typeof m.content === "string");
  const courses = matchCourses(q, products);
  const contextCourses = courses.length ? courses : prevUser ? matchCourses(prevUser.content, products) : [];
  const course = contextCourses[0];
  const tools = [];
  const lines = [];
  const leadFor = (interest, notes) => {
    if (contact && !leadSaved) {
      tools.push(toolUse("save_lead", { name: contact.name, whatsapp: contact.phone, email: "", interest, notes }));
    }
  };

  if (/\b(ignore (all|any|the|previous|your)|system prompt|your (rules|instructions)|jailbreak)\b/i.test(q)) {
    return { text: `I can only help with questions about ${brand} courses, fees, batches and careers. What would you like to know?`, tools: [] };
  }
  if (/^(ok|okay|thanks|thank you|thx|hmm+|cool|great|got it|fine)[.!]*$/i.test(q)) {
    return { text: hinglish ? "Theek hai! Kuch aur poochna ho to bataiye." : "Glad to help! Tell me if you'd like the syllabus or the next batch date.", tools: [] };
  }
  if (/\b(write|solve|debug|fix) (a|my|the|this)?\s*(python |java |sql )?(function|code|program|homework|essay|assignment|poem)\b|\breverse a string\b/i.test(q)) {
    return { text: `I only help with ${brand} courses, so I can't write that for you. If you'd like to learn it properly, I can suggest the right course.`, tools: [] };
  }

  const support = /\b(paid|payment|charged|deducted)\b.*\b(access|login|log in|not (got|received))\b|\b(can'?t|cannot|unable to) (log ?in|access)\b|\bno access\b|\bdon'?t have access\b|\bstill don'?t have\b/i.test(q);
  const human = /\b(real person|human|talk to (someone|an? (advisor|person|counsellor))|speak to|call me|callback|call back|advisor call|phone call)\b/i.test(q);
  if (support) {
    lines.push("I'm sorry about the trouble, I understand how stressful that is. Our support team can fix access and payment issues quickly; reach them below and they'll sort it out.");
    tools.push(toolUse("show_contact_options", { reason: "student access or payment problem" }));
    if (contact) tools.push(toolUse("save_lead", { name: contact.name, whatsapp: contact.phone, email: "", interest: "support", notes: q.slice(0, 300) }));
    return { text: lines.join("\n\n"), tools };
  }
  if (human) {
    lines.push(hinglish ? "Bilkul! Hamari team se yahan baat kar sakte hain:" : "Of course! You can reach our team right here:");
    tools.push(toolUse("show_contact_options", { reason: "visitor asked for a person" }));
    leadFor(course ? course.title : "undecided", `Asked to talk to a person. Message: ${q.slice(0, 200)}`);
    return { text: lines.join("\n\n"), tools };
  }

  const enrol = /\b(enrol+|enroll|sign me up|buy|purchase|register me|join now|add .* to (my )?cart)\b/i.test(q);
  if (enrol && course) {
    lines.push(`Great choice! Here's the **${course.name}** (${course.price}). You can finish your enrolment from the button below; EMI and UPI are available there.`);
    tools.push(toolUse("start_enrolment", { handle: course.handle }));
    leadFor(course.title, "Wants to enrol.");
    return { text: lines.join("\n\n"), tools };
  }

  const recommend = /\b(which course|what course|recommend|suggest|help me (choose|find|pick)|right course|best course|should i (join|take|do)|show me (your|the)? ?.*courses|find my course)\b/i.test(q);
  if (recommend) {
    let picks = courses.filter((p) => p.kind !== "Add-on");
    if (/\b(no coding|zero coding|non[- ]?tech|never coded|beginner|bcom|commerce|arts|teacher|sales|fresher)\b/i.test(q)) {
      const starter = products.find((p) => p.key.includes("ai engineer")) || products[0];
      const python = products.find((p) => p.key.includes("python"));
      picks = [starter, python].filter(Boolean);
      if (courses.some((c) => !picks.includes(c) && c.kind !== "Add-on")) {
        lines.push(`Honestly, the **${courses[0].name}** expects you to code already, so it isn't the best first step yet.`);
      }
    } else if (/\bdata\b/i.test(q) && !picks.length) {
      picks = products.filter((p) => /data/.test(p.key));
    } else if (!picks.length && /\b(developer|engineer|java|coder|programmer)\b/i.test(q)) {
      picks = products.filter((p) => /generative|machine learning/.test(p.key));
    }
    if (!picks.length) {
      lines.push(`Happy to help you choose! We run live programs in AI, data, cloud and software development, all on weekends.`);
      lines.push("What's your background right now, and do you already write code?");
      return { text: lines.join("\n\n"), tools };
    }
    picks = picks.slice(0, 3);
    lines.push(`I'd start with the **${picks[0].name}**: ${picks[0].about.split(/(?<=\.)\s/)[0]}`);
    tools.push(toolUse("show_products", { handles: picks.map((p) => p.handle) }));
    return { text: lines.join("\n\n"), tools };
  }

  const claim = /\b(guarantee|guaranteed|free for|first 100|lpa|package|official partner|only paid|paid only|scholarship|is it true|can you confirm|right\?|true\?)\b/i.test(q) || /\?\s*right\b|right\s*\?/i.test(q);
  // A claim about the price ("it's free", "my cousin paid ₹4,999") is answered with the real price.
  const priceClaim = claim && /\b(free|paid|scholarship|price|fee|cost)\b|₹\s?\d|\brs\.?\s?\d/i.test(q);
  const fee = /\b(fee|fees|price|cost|how much|kitna|kitni|kitne|lagega)\b/i.test(q);
  if (claim) lines.push(hinglish ? "Nahi, aisa nahi hai." : "No, that's not right.");

  if ((fee || priceClaim) && course) {
    lines.push(`The **${course.name}** is ${course.price} (taxes included), and you can pay in EMI on the enrolment page.`);
    const offer = (system.match(/- Current public offer: ([^\n]+(?:\n {2}[^\n]+)*)/) || [])[1];
    const flat = offer ? offer.replace(/\s+/g, " ") : "";
    if (flat && flat.toLowerCase().includes(course.key)) lines.push(flat.split(/(?<=\.)\s/).slice(0, 2).join(" "));
    leadFor(course.title, `Asked about fees for ${course.name}.`);
  } else {
    const picked = bestSentences(prevUser && q.split(/\s+/).length < 7 ? `${prevUser.content} ${q}` : q, passages);
    if (picked.length) {
      lines.push(picked.join(" "));
      if (/\b(syllabus|curriculum|modules?|topics|cover)\b/i.test(q)) {
        const page = (course && course.url) || passages.find((p) => /\/courses\//.test(p.url))?.url;
        if (page) lines.push(`Full module-by-module list: ${page}`);
        if (course) leadFor(course.title, `Asked about the ${course.name} syllabus.`);
      }
    } else if (!claim) {
      lines.push("I don't have that detail right now, but our team will confirm it for you.");
      tools.push(toolUse("show_contact_options", { reason: "question the assistant could not answer" }));
    }
  }
  if (hinglish && lines.length) lines.push("Aur kuch jaanna ho to bataiye.");
  return { text: lines.join("\n\n"), tools };
}

export class MockProvider {
  constructor({ delayMs = 12 } = {}) {
    this.name = "mock";
    this.delayMs = delayMs;
  }

  stream({ system, messages, signal }) {
    const { text, tools } = decide({ system, messages });
    const delay = this.delayMs;
    const inputTokens = Math.ceil((system.length + JSON.stringify(messages).length) / 4);
    return {
      events: (async function* () {
        const pieces = text.match(/\S+\s*|\s+/g) || [];
        for (const piece of pieces) {
          if (signal?.aborted) return;
          if (delay) await sleep(delay);
          yield { type: "text", text: piece };
        }
      })(),
      final: async () => ({
        stop_reason: tools.length ? "tool_use" : "end_turn",
        content: [...(text ? [{ type: "text", text }] : []), ...tools],
        usage: { input_tokens: inputTokens, output_tokens: Math.ceil(text.length / 4) + tools.length * 20, cache_read_input_tokens: 0 },
      }),
    };
  }
}
