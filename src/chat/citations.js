// Citations: which retrieved chunks an answer actually drew on.
//
// The model is told never to talk about "sources" to the visitor (the original widget shows none), so
// citations are attributed after the answer, not asked of the model: each chunk that was put in front of
// the model (auto-injected passages and search_knowledge results) is scored by how many of the answer's
// distinctive words it contains. A chunk whose URL the answer links to is always cited. The result is
// streamed as a {sources:[...]} event (the widget ignores it, a custom front end can render it), saved on
// the chat turn, and shown in the admin transcript, so every answer can be traced to its KB chunks.

import { tokenize } from "../retrieval/bm25.js";

const MIN_SHARED = 3;
const MIN_SCORE = 0.15;

export function citeSources(reply, chunks, { max = 3 } = {}) {
  const text = String(reply || "");
  const unique = [...new Map((chunks || []).filter((c) => c?.id != null).map((c) => [c.id, c])).values()];
  if (!text.trim() || !unique.length) return [];

  const chunkTokens = unique.map((c) => new Set(tokenize(`${c.title} ${c.section} ${c.text}`)));
  // Words found in most candidates ("course", the brand name) say nothing about which one was used.
  const df = new Map();
  for (const set of chunkTokens) for (const t of set) df.set(t, (df.get(t) || 0) + 1);
  const common = (t) => unique.length >= 4 && df.get(t) > unique.length / 2;
  const replyTokens = new Set(tokenize(text).filter((t) => !common(t)));
  if (!replyTokens.size) return [];

  const scored = unique.map((c, i) => {
    let shared = 0;
    for (const t of replyTokens) if (chunkTokens[i].has(t)) shared++;
    const linked = c.url && text.includes(c.url);
    return { c, shared, score: linked ? 1 : shared / Math.min(replyTokens.size, 40), linked };
  });
  return scored
    .filter((s) => s.linked || (s.shared >= MIN_SHARED && s.score >= MIN_SCORE))
    .sort((a, b) => b.score - a.score || b.shared - a.shared)
    .slice(0, max)
    .map(({ c, score }) => ({ id: c.id, title: c.title, section: c.section || "", url: c.url, score: Math.round(score * 100) / 100 }));
}
