// Keyword search (BM25) over the knowledge-base chunks: the retrieval half of the bot's RAG.
// The index lives in memory in each app process and is rebuilt from Postgres whenever a new KB build
// becomes active (see kb-index.js). Same scoring as before: BM25 with title/section boost, synonyms at
// half weight, a per-type weight and at most `perUrl` passages per page.

const K1 = 1.2;
const B = 0.75;
// Course pages and FAQs answer most visitor questions; blog posts are background.
export const TYPE_WEIGHT = { faq: 1.35, course: 1.25, page: 1.1, blog: 0.8 };

const STOP = new Set(
  ("a an and are as at be but by can do does for from how i if in into is it its me my of on or our " +
    "so that the their them then there these they this to us was we what when where which who why will " +
    "with you your yours am have has had would could should about also any all just than too very " +
    "hai kya ka ki ke ko se mein me hain")
    .split(" "),
);

// Course names and words people type in many forms.
export const SYNONYMS = {
  aie: ["ai", "engineer"],
  ml: ["machine", "learning"],
  genai: ["generative", "ai"],
  devops: ["cloud", "kubernetes"],
  emi: ["instalment", "installment"],
  fee: ["price", "cost"],
  fees: ["price", "cost"],
  price: ["fee", "cost"],
  cost: ["fee", "price"],
  refund: ["cancel", "transfer"],
  placement: ["career", "hiring", "partner"],
  job: ["placement", "career"],
  syllabus: ["curriculum", "module", "week"],
  curriculum: ["syllabus", "module"],
  timing: ["schedule", "saturday", "sunday"],
  batch: ["start", "enrolment"],
  certificate: ["certification"],
  login: ["dashboard", "password", "access"],
};

function stem(t) {
  if (t.length > 4 && t.endsWith("ies")) return t.slice(0, -3) + "y";
  if (t.length > 4 && t.endsWith("es") && !t.endsWith("ses")) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

export function tokenize(s) {
  const out = [];
  for (const raw of String(s).toLowerCase().split(/[^\p{L}\p{N}+#-]+/u)) {
    if (!raw) continue;
    // Keep codes like "pl-300" or "saa-c03" whole, and also index their parts.
    const parts = raw.includes("-") ? [raw, ...raw.split("-")] : [raw];
    for (const p of parts) {
      const t = stem(p.replace(/^[-#+]+|[-#+]+$/g, ""));
      if (t.length > 1 && !STOP.has(t)) out.push(t);
    }
  }
  return out;
}

export class Bm25Index {
  /** @param {{id?: number, url: string, title: string, type: string, section: string, text: string}[]} chunks */
  constructor(chunks, { version = 0 } = {}) {
    this.version = version;
    this.docs = chunks.map((c) => {
      const head = tokenize(`${c.title} ${c.section}`);
      // Title and section words count three times.
      const terms = [...head, ...head, ...head, ...tokenize(c.text)];
      const tf = new Map();
      for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
      return { chunk: c, tf, len: terms.length };
    });
    this.avgLen = this.docs.reduce((n, d) => n + d.len, 0) / Math.max(this.docs.length, 1);
    this.df = new Map();
    this.postings = new Map();
    this.docs.forEach((d, i) => {
      for (const t of d.tf.keys()) {
        this.df.set(t, (this.df.get(t) || 0) + 1);
        if (!this.postings.has(t)) this.postings.set(t, []);
        this.postings.get(t).push(i);
      }
    });
  }

  get size() {
    return this.docs.length;
  }

  idf(t) {
    const n = this.df.get(t) || 0;
    return Math.log(1 + (this.docs.length - n + 0.5) / (n + 0.5));
  }

  /** Best-matching chunks for a query, at most `perUrl` per page so results cover several sources. */
  search(query, { limit = 5, perUrl = 2, types } = {}) {
    const terms = new Map(); // term -> weight (synonyms count half)
    for (const t of tokenize(query)) {
      terms.set(t, Math.max(terms.get(t) || 0, 1));
      for (const s of SYNONYMS[t] || []) terms.set(s, Math.max(terms.get(s) || 0, 0.5));
    }
    if (!terms.size) return [];

    const scores = new Map();
    for (const [t, w] of terms) {
      const list = this.postings.get(t);
      if (!list) continue;
      const weight = this.idf(t) * w;
      for (const i of list) {
        const d = this.docs[i];
        const f = d.tf.get(t);
        const s = (weight * f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.len) / this.avgLen));
        scores.set(i, (scores.get(i) || 0) + s);
      }
    }

    const ranked = [...scores.entries()]
      .map(([i, s]) => [i, s * (TYPE_WEIGHT[this.docs[i].chunk.type] || 1)])
      .filter(([i]) => !types || types.includes(this.docs[i].chunk.type))
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]);

    const out = [];
    const perUrlCount = new Map();
    for (const [i, score] of ranked) {
      const c = this.docs[i].chunk;
      const n = perUrlCount.get(c.url) || 0;
      if (n >= perUrl) continue;
      perUrlCount.set(c.url, n + 1);
      out.push({ ...c, score: Math.round(score * 100) / 100 });
      if (out.length >= limit) break;
    }
    return out;
  }
}

// ---------- past dates ----------
// Crawled pages keep old batch dates ("Next cohort 21 Nov 2026") until the next rebuild. Dates before
// today are masked so the bot never quotes them; the core facts carry the current dates.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON = "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const DAY_FIRST = new RegExp(`\\b(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON}\\b,?(?:\\s+(20\\d\\d))?`, "g");
const MONTH_FIRST = new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d\\d)\\b`, "g");

function isPast(day, mon, year, today) {
  const m = MONTHS.indexOf(String(mon).slice(0, 3).toLowerCase());
  const d = Number(day);
  if (m < 0 || d < 1 || d > 31) return false;
  let y = year ? Number(year) : today.getFullYear();
  // No year: take the nearest occurrence (a "5 Jan" seen in December means next January).
  if (!year && m - today.getMonth() < -6) y += 1;
  if (!year && m - today.getMonth() > 6) y -= 1;
  return new Date(y, m, d) < new Date(today.getFullYear(), today.getMonth(), today.getDate());
}

export function scrubPastDates(text, today = new Date()) {
  return String(text)
    .replace(DAY_FIRST, (all, d, mon, y) => (isPast(d, mon, y, today) ? "[past date]" : all))
    .replace(MONTH_FIRST, (all, mon, d, y) => (isPast(d, mon, y, today) ? "[past date]" : all));
}

export function formatResults(results, maxCharsEach = 1400, today = new Date()) {
  if (!results.length) return "No matching knowledge-base passages.";
  return results
    .map((r, i) => {
      const where = [r.title, r.section].filter(Boolean).join(" › ");
      const clean = scrubPastDates(r.text, today);
      const text = clean.length > maxCharsEach ? clean.slice(0, maxCharsEach) + " …" : clean;
      return `[${i + 1}] ${scrubPastDates(where, today)}\nSource: ${r.url}\n${text}`;
    })
    .join("\n\n");
}
