// Writes dist/widget.js: public/widget.js with the brand config baked in, plus a content hash, for
// uploading to a CDN (S3 + CloudFront). The server renders the same file at /widget.js.
//
//   node scripts/build-widget.mjs [brandFile]      default config/brand.json

import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { loadBrand } from "../src/config/brand.js";
import { renderWidget } from "../src/http/routes/site.js";

const brand = loadBrand(process.argv[2] || process.env.BRAND_FILE || "config/brand.json");
const js = renderWidget(brand);
const hash = createHash("sha256").update(js).digest("hex").slice(0, 10);
await mkdir("dist", { recursive: true });
await writeFile("dist/widget.js", js);
await writeFile(`dist/widget.${hash}.js`, js);
console.log(`dist/widget.js and dist/widget.${hash}.js (${(js.length / 1024).toFixed(1)} KB) for ${brand.name}`);
