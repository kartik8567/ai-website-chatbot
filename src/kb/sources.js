// Knowledge-base sources: a local folder of markdown files, and a site crawl driven by its sitemap.
// Both produce documents { url, title, type, text } for the chunker.

import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { htmlToText, mainContent, titleOf } from "./chunker.js";

const TYPES = new Set(["faq", "course", "page", "blog"]);

/** Parses one markdown file with a --- front-matter block (title, type, url). Returns null without one. */
export function parseMarkdown(src, file = "") {
  const m = String(src).replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  if (!meta.url || !TYPES.has(meta.type)) throw new Error(`${file}: front matter needs url and type (faq|course|page|blog)`);
  return { url: meta.url, title: meta.title || "", type: meta.type, text: m[2].replace(/\r\n/g, "\n").trim() };
}

/**
 * FAQ files become one document per "## Question" so each answer is its own retrieval chunk;
 * other files stay whole and are chunked by section.
 */
export function expandFaq(doc) {
  if (doc.type !== "faq") return [doc];
  const out = [];
  for (const part of doc.text.split(/\n(?=## )/)) {
    const q = part.match(/^## (.+)\n([\s\S]+)$/);
    if (q && q[2].trim()) out.push({ url: doc.url, title: "Common question", type: "faq", text: `## ${q[1].trim()}\n${q[2].trim()}` });
  }
  return out;
}

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (e.name.endsWith(".md")) out.push(p);
  }
  return out.sort();
}

export async function markdownDocs(dir) {
  const docs = [];
  for (const file of await walk(dir)) {
    const doc = parseMarkdown(await readFile(file, "utf8"), relative(dir, file));
    if (doc) docs.push(...expandFaq(doc)); // files without front matter (core-facts.md) are prompt-only
  }
  return docs;
}

// ---------- sitemap crawl ----------

const UA = { "user-agent": "ai-website-chatbot-kb-builder/1.0" };

export function locs(xml) {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, "&"));
}

export function classify(url) {
  const path = new URL(url).pathname;
  if (/\/(blog|blogs|articles|guides)\//.test(path)) return "blog";
  if (/\/(courses|products|programs)\/[^/]+/.test(path) || /-course$/.test(path)) return "course";
  return "page";
}

/**
 * Crawls a site from its sitemap (a sitemap index or a urlset), politely: a small concurrency pool, a gap
 * between requests, retries with growing back-off on 429/5xx. Pages that fail are skipped and reported.
 */
export async function sitemapDocs(sitemapUrl, {
  fetchImpl = fetch, concurrency = 4, gapMs = 250, tries = 4, brandName = "", skip = [], logger, maxPages = 2000,
} = {}) {
  let nextSlot = 0;
  async function get(url) {
    for (let i = 1; ; i++) {
      const wait = Math.max(0, nextSlot - Date.now());
      nextSlot = Math.max(nextSlot, Date.now()) + gapMs;
      if (wait) await new Promise((r) => setTimeout(r, wait));
      try {
        const res = await fetchImpl(url, { headers: UA, signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
        return await res.text();
      } catch (err) {
        if (i >= tries || (err.status && err.status < 500 && err.status !== 429)) throw new Error(`${url}: ${err.message}`, { cause: err });
        if (err.status === 429) nextSlot = Date.now() + 2000 * i;
        await new Promise((r) => setTimeout(r, 300 * i));
      }
    }
  }

  const pageUrls = new Set();
  const queue = [sitemapUrl];
  const seenMaps = new Set();
  while (queue.length) {
    const map = queue.shift();
    if (seenMaps.has(map)) continue;
    seenMaps.add(map);
    const xml = await get(map);
    const found = locs(xml);
    if (/<sitemapindex/i.test(xml)) queue.push(...found);
    else for (const u of found) pageUrls.add(u);
  }
  const urls = [...pageUrls].filter((u) => !skip.some((re) => re.test(u))).slice(0, maxPages);
  logger?.info?.({ pages: urls.length }, "sitemap pages");

  const docs = [];
  const failed = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
      while (next < urls.length) {
        const url = urls[next++];
        try {
          const html = await get(url);
          const text = htmlToText(mainContent(html));
          if (text) docs.push({ url, title: titleOf(html, brandName), type: classify(url), text });
        } catch (err) {
          failed.push({ url, error: err.message });
        }
      }
    }),
  );
  docs.sort((a, b) => a.url.localeCompare(b.url));
  return { docs, failed };
}
