// Turns documents (markdown with #/##/### headings) into retrieval chunks, and HTML pages into that text.
//
// Heading-aware: every chunk knows its heading path ("Fees › EMI"), small sibling sections are packed
// together up to ~220 words, and a section longer than 420 words is split into windows that overlap by
// ~50 words, so a fact that straddles a boundary is still whole in at least one chunk.

import { createHash } from "node:crypto";

export const TARGET_WORDS = 220;
export const MAX_WORDS = 420;
export const OVERLAP_WORDS = 50;
const MIN_WORDS = 12;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: "…", middot: "·", rarr: "→", larr: "←",
  times: "×", bull: "•", trade: "™", reg: "®", copy: "©", rupee: "₹", check: "✓", star: "★" };

export function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

export function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<(script|style|svg|noscript|template|iframe|form|select|button)\b[\s\S]*?<\/\1>/gi, " ")
      // Site headers, menus and footers sometimes sit inside <main>.
      .replace(/<(header|nav|footer)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      // h1/h2 become "##", h3/h4 "###", so the chunker keeps the page's heading structure.
      .replace(/<h([1-4])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, l, t) => `\n\n${Number(l) <= 2 ? "##" : "###"} ${t.replace(/<[^>]+>/g, " ")}\n`)
      .replace(/<li[^>]*>/gi, "\n- ")
      .replace(/<(td|th)[^>]*>/gi, " | ")
      .replace(/<(br|p|div|tr|section|article|summary|details|dt|dd|blockquote)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/^#{1,6} *$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The page's main content: <main>…</main> if present, else <body>. */
export function mainContent(html) {
  const start = html.search(/<main\b/i);
  if (start >= 0) {
    const end = html.indexOf("</main>", start);
    return html.slice(start, end < 0 ? undefined : end);
  }
  const body = html.match(/<body\b[\s\S]*<\/body>/i);
  return body ? body[0] : html;
}

export function titleOf(html, brandName = "") {
  const m = html.match(/<title>([\s\S]*?)<\/title>/i);
  if (!m) return "";
  let t = decodeEntities(m[1]).replace(/\s+/g, " ").trim();
  if (brandName) t = t.replace(new RegExp(`\\s*[–|-]\\s*${brandName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*$`, "i"), "");
  return t;
}

export function words(s) {
  return s.split(/\s+/).filter(Boolean).length;
}

/** Splits text into sections: { path: ["H2", "H3"], lines: [...] }. "# Title" lines are the document title. */
export function sections(text) {
  const out = [];
  const path = [];
  let cur = { path: [], lines: [] };
  for (const raw of String(text).split("\n")) {
    const line = raw.trim();
    const h = line.match(/^(#{1,6})\s+(.+)$/);
    if (h) {
      if (cur.lines.length) out.push(cur);
      const level = h[1].length;
      if (level > 1) {
        path.length = level - 2;
        path[level - 2] = h[2].trim();
      } else path.length = 0;
      cur = { path: path.filter(Boolean), lines: [] };
    } else if (line) {
      cur.lines.push(...splitLongLine(line));
    }
  }
  if (cur.lines.length) out.push(cur);
  return out;
}

/** A single line longer than a chunk (a wall of text) is cut at sentence ends. */
function splitLongLine(line) {
  if (words(line) <= MAX_WORDS / 2) return [line];
  const out = [];
  let buf = "";
  for (const sentence of line.split(/(?<=[.!?])\s+/)) {
    if (buf && words(buf) + words(sentence) > MAX_WORDS / 2) {
      out.push(buf);
      buf = "";
    }
    buf = buf ? `${buf} ${sentence}` : sentence;
  }
  if (buf) out.push(buf);
  return out;
}

/** Windows of at most MAX_WORDS over lines, each starting ~OVERLAP_WORDS before the previous one ended. */
export function overlappingWindows(lines, max = MAX_WORDS, overlap = OVERLAP_WORDS) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    let n = 0;
    let j = i;
    while (j < lines.length && (j === i || n + words(lines[j]) <= max)) n += words(lines[j++]);
    out.push(lines.slice(i, j));
    if (j >= lines.length) break;
    let back = j;
    let carried = 0;
    while (back > i + 1 && carried < overlap) carried += words(lines[--back]);
    i = back;
  }
  return out;
}

export function chunkDoc({ url, title, type, text }) {
  const chunks = [];
  const label = (paths) => [...new Set(paths.map((p) => p.join(" › ")).filter(Boolean))].slice(0, 3).join(" · ");
  const emit = (paths, lines) => {
    const body = lines.join("\n").trim();
    if (words(body) >= MIN_WORDS) chunks.push({ url, title, type, section: label(paths), text: body });
  };
  // Each section's text starts with its own heading so the words are searchable inside the chunk too.
  const withHeading = (s) => (s.path.length ? [`${s.path[s.path.length - 1]}:`, ...s.lines] : s.lines);

  let buf = { paths: [], lines: [] };
  const flush = () => {
    if (buf.lines.length) emit(buf.paths, buf.lines);
    buf = { paths: [], lines: [] };
  };
  for (const s of sections(text)) {
    const lines = withHeading(s);
    const n = words(lines.join(" "));
    if (n > MAX_WORDS) {
      flush();
      const head = s.path.length ? lines[0] : null;
      for (const w of overlappingWindows(head ? lines.slice(1) : lines)) emit([s.path], head ? [head, ...w] : w);
      continue;
    }
    // Pack small consecutive sections together (each keeps its heading line) up to the target size.
    if (buf.lines.length && words(buf.lines.join(" ")) + n > MAX_WORDS) flush();
    buf.paths.push(s.path);
    buf.lines.push(...lines);
    if (words(buf.lines.join(" ")) >= TARGET_WORDS) flush();
  }
  flush();
  return chunks;
}

/** The text that gets embedded: where the chunk sits ("Title › Section") plus the chunk itself. */
export function embeddingText(c) {
  return `${[c.title, c.section].filter(Boolean).join(" › ")}\n${c.text}`;
}

/** Drops boilerplate that repeats across many pages (CTAs, footers, newsletter boxes) and exact duplicates. */
export function dedupeChunks(chunks) {
  const key = (t) => createHash("sha1").update(t.toLowerCase().replace(/\W+/g, "")).digest("hex");
  const seen = new Map();
  for (const c of chunks) {
    const k = key(c.text);
    if (!seen.has(k)) seen.set(k, new Set());
    seen.get(k).add(c.url);
  }
  const kept = new Set();
  return chunks.filter((c) => {
    const k = key(c.text);
    if (seen.get(k).size > 3 || kept.has(k)) return false;
    kept.add(k);
    return true;
  });
}
