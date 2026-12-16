// Turns documents (markdown-ish text with "## " headings) into retrieval chunks of ~220–420 words,
// and HTML pages into that text. Same rules as the original crawler.

import { createHash } from "node:crypto";

export const TARGET_WORDS = 220;
export const MAX_WORDS = 420;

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
      .replace(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi, (_, t) => `\n\n## ${t.replace(/<[^>]+>/g, " ")}\n`)
      .replace(/<li[^>]*>/gi, "\n- ")
      .replace(/<(td|th)[^>]*>/gi, " | ")
      .replace(/<(br|p|div|tr|section|article|summary|details|dt|dd|blockquote)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/^## *$/gm, "")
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

export function chunkDoc({ url, title, type, text }) {
  const sections = [];
  let cur = { heading: "", body: [] };
  for (const line of text.split("\n")) {
    if (line.startsWith("## ")) {
      if (cur.body.length || cur.heading) sections.push(cur);
      cur = { heading: line.slice(3).trim(), body: [] };
    } else if (line.trim()) {
      cur.body.push(line.trim());
    }
  }
  sections.push(cur);

  // Merge small sections forward; split large ones by lines.
  const chunks = [];
  let buf = { headings: [], lines: [] };
  const flush = () => {
    const body = buf.lines.join("\n").trim();
    if (words(body) >= 12) {
      chunks.push({ url, title, type, section: buf.headings.filter(Boolean).slice(0, 3).join(" › "), text: body });
    }
    buf = { headings: [], lines: [] };
  };
  for (const s of sections) {
    const lines = s.heading ? [`${s.heading}:`, ...s.body] : s.body;
    for (const line of lines) {
      if (words(buf.lines.join(" ")) + words(line) > MAX_WORDS) flush();
      if (!buf.lines.length || line === `${s.heading}:`) buf.headings.push(s.heading);
      buf.lines.push(line);
    }
    if (words(buf.lines.join(" ")) >= TARGET_WORDS) flush();
  }
  flush();
  return chunks;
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
