// Static and generated pages: /widget.js (with the brand config baked in), the self-hosted font, the
// privacy page and the demo host pages, plus /healthz and /readyz.

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { widgetBrand } from "../../config/brand.js";

const PUBLIC = fileURLToPath(new URL("../../../public/", import.meta.url));
const FONT_FILES = fileURLToPath(new URL("../../../node_modules/@fontsource/sora/files/", import.meta.url));

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** widget.js with the brand JSON substituted for its placeholder (also used by `npm run build:widget`). */
export function renderWidget(brand) {
  const src = readFileSync(PUBLIC + "widget.js", "utf8");
  const json = JSON.stringify(widgetBrand(brand)).replace(/</g, "\\u003c");
  return src.replace("/*__BRAND_CONFIG__*/null", json);
}

export function fontCss(family) {
  return [400, 600, 700, 800]
    .map(
      (w) =>
        `@font-face{font-family:'${family}';font-style:normal;font-display:swap;font-weight:${w};` +
        `src:url(files/sora-latin-${w}-normal.woff2) format('woff2')}`,
    )
    .join("\n");
}

/** Fills {{brand.*}} placeholders in an HTML template. */
export function fillTemplate(html, brand) {
  return html.replace(/\{\{\s*brand\.([\w.]+)\s*\}\}/g, (_, path) => esc(path.split(".").reduce((o, k) => o?.[k], brand) ?? ""));
}

export function siteRoutes({ brand, ready }) {
  const router = express.Router();
  const crossOrigin = (res) => res.set({ "cross-origin-resource-policy": "cross-origin", "access-control-allow-origin": "*" });

  const widget = renderWidget(brand);
  const widgetTag = `"${createHash("sha1").update(widget).digest("base64url").slice(0, 20)}"`;
  router.get("/widget.js", (req, res) => {
    crossOrigin(res);
    res.set({ "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300", etag: widgetTag });
    if (req.get("if-none-match") === widgetTag) return res.status(304).end();
    res.send(widget);
  });

  const css = fontCss(brand.font.family);
  router.get("/fonts/sora.css", (req, res) => {
    crossOrigin(res);
    res.set({ "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=86400" });
    res.send(css);
  });
  router.use(
    "/fonts/files",
    (req, res, next) => (crossOrigin(res), next()),
    express.static(FONT_FILES, { immutable: true, maxAge: "365d", index: false }),
  );
  router.use("/brand", (req, res, next) => (crossOrigin(res), next()));

  // Pages with brand placeholders.
  for (const [route, file] of [["/", "index.html"], ["/index.html", "index.html"], ["/demo.html", "demo.html"], ["/privacy.html", "privacy.html"]]) {
    const html = fillTemplate(readFileSync(PUBLIC + file, "utf8"), brand);
    router.get(route, (req, res) => res.type("html").send(html));
  }
  router.get("/preview.js", (req, res) => {
    res.type("text/javascript").send(fillTemplate(readFileSync(PUBLIC + "preview.js", "utf8"), brand));
  });

  // A demo course page per catalogue item, so the course-page greeting and teaser can be tried.
  const courseTpl = readFileSync(PUBLIC + "course.html", "utf8");
  router.get("/courses/:handle", (req, res, next) => {
    const c = brand.courses.find((x) => x.handle === req.params.handle);
    if (!c) return next();
    const html = fillTemplate(courseTpl, brand)
      .replaceAll("{{course.title}}", esc(c.title))
      .replaceAll("{{course.about}}", esc(c.about))
      .replaceAll("{{course.kind}}", esc(c.kind));
    res.type("html").send(html);
  });

  router.get("/admin/", (req, res) => res.sendFile(PUBLIC + "admin/index.html"));

  router.get("/healthz", (req, res) => res.json({ ok: true }));
  router.get("/readyz", async (req, res) => {
    const state = await ready();
    res.status(state.ok ? 200 : 503).json(state);
  });

  router.use(express.static(PUBLIC, { index: false, maxAge: "5m" }));
  return router;
}
