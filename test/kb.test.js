// Knowledge-base builds: sitemap crawl (index recursion, retries, failures), versioned builds with an
// atomic switch, keeping the previous chunks for pages that failed, and live reload over LISTEN/NOTIFY.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { embedder, setupDb } from "./helpers.js";
import { sitemapDocs } from "../src/kb/sources.js";
import { activeBuild, buildKnowledgeBase, loadActiveChunks } from "../src/kb/store.js";
import { KnowledgeIndex } from "../src/retrieval/kb-index.js";

let pool;
let logger;
let server;
let base;
const hits = new Map();
let refundStatus = 200;

const page = (title, body) =>
  `<html><head><title>${title} | Brightpath Academy</title></head><body><nav>Home Courses</nav><main><h1>${title}</h1>${body}</main><footer>© Brightpath</footer></body></html>`;
const para = (s) => `<p>${s} ${"This sentence adds enough words for the chunker to keep the passage as a chunk. ".repeat(2)}</p>`;

before(async () => {
  ({ pool, logger } = await setupDb());
  server = createServer((req, res) => {
    hits.set(req.url, (hits.get(req.url) || 0) + 1);
    const xml = (s) => res.writeHead(200, { "content-type": "application/xml" }).end(s);
    const html = (s, status = 200) => res.writeHead(status, { "content-type": "text/html" }).end(s);
    switch (req.url) {
      case "/sitemap.xml":
        return xml(`<sitemapindex><sitemap><loc>${base}/sitemap-pages.xml</loc></sitemap><sitemap><loc>${base}/sitemap-courses.xml</loc></sitemap></sitemapindex>`);
      case "/sitemap-pages.xml":
        return xml(`<urlset><url><loc>${base}/pages/refunds</loc></url><url><loc>${base}/pages/flaky</loc></url><url><loc>${base}/blog/hello</loc></url></urlset>`);
      case "/sitemap-courses.xml":
        return xml(`<urlset><url><loc>${base}/courses/zeta-course</loc></url></urlset>`);
      case "/pages/refunds":
        return refundStatus === 200 ? html(page("Refund policy", para("Refunds within seven days of the batch start."))) : html("gone", refundStatus);
      case "/pages/flaky":
        // fails once with 503, then works: the crawler retries
        return hits.get(req.url) === 1 ? html("busy", 503) : html(page("Flaky page", para("Weekend classes run live.")));
      case "/blog/hello":
        return html(page("Hello blog", para("A blog post about learning SQL.")));
      case "/courses/zeta-course":
        return html(page("Zeta course", para("The Zeta course teaches quantum widgets for twelve weeks.")));
      default:
        return html("not found", 404);
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  server.close();
  // Leave the shared test database with the normal markdown knowledge base active.
  await buildKnowledgeBase(pool, { markdownDir: "knowledge", brandName: "Brightpath Academy", embedder });
  await pool.end();
});

describe("sitemap crawl", () => {
  test("follows a sitemap index, retries a 503, classifies pages and strips site chrome", async () => {
    const { docs, failed } = await sitemapDocs(`${base}/sitemap.xml`, { gapMs: 0, brandName: "Brightpath Academy" });
    assert.deepEqual(failed, []);
    assert.equal(docs.length, 4);
    const byUrl = Object.fromEntries(docs.map((d) => [new URL(d.url).pathname, d]));
    assert.equal(byUrl["/courses/zeta-course"].type, "course");
    assert.equal(byUrl["/blog/hello"].type, "blog");
    assert.equal(byUrl["/pages/refunds"].title, "Refund policy");
    assert.doesNotMatch(byUrl["/pages/refunds"].text, /Home Courses|©/);
    assert.equal(hits.get("/pages/flaky"), 2);
  });
});

describe("builds", () => {
  test("a build switches atomically, keeps 3 builds, and NOTIFY reloads a running index", async () => {
    const index = new KnowledgeIndex(pool, logger, { pollMs: 60_000 });
    await index.start();
    try {
      const before = index.version;
      const { buildId, stats } = await buildKnowledgeBase(pool, { sitemapUrl: `${base}/sitemap.xml`, markdownDir: "knowledge", brandName: "Brightpath Academy" });
      assert.ok(buildId > before);
      assert.equal(stats.failed, 0);
      assert.equal((await activeBuild(pool)).id, buildId);
      // the running index picks the new build up by itself
      for (let i = 0; i < 200 && index.version !== buildId; i++) await new Promise((r) => setTimeout(r, 25));
      assert.equal(index.version, buildId);
      assert.equal(index.search("quantum widgets")[0].url, `${base}/courses/zeta-course`);
      const { rows } = await pool.query("SELECT count(*)::int AS n, count(*) FILTER (WHERE is_active)::int AS active FROM kb_builds");
      assert.ok(rows[0].n <= 3);
      assert.equal(rows[0].active, 1);
    } finally {
      await index.stop();
    }
  });

  test("pages that fail in a later crawl keep their chunks from the previous build", async () => {
    refundStatus = 500;
    const { stats, failed } = await buildKnowledgeBase(pool, { sitemapUrl: `${base}/sitemap.xml`, brandName: "Brightpath Academy" });
    refundStatus = 200;
    assert.equal(failed.length, 1);
    assert.ok(stats.keptFromPrevious >= 1);
    const { chunks } = await loadActiveChunks(pool);
    assert.ok(chunks.some((c) => c.url === `${base}/pages/refunds`), "refund page still searchable");
  });

  test("an empty build is refused and the active build stays", async () => {
    const active = (await activeBuild(pool)).id;
    await assert.rejects(buildKnowledgeBase(pool, {}), /no chunks/);
    assert.equal((await activeBuild(pool)).id, active);
  });
});
