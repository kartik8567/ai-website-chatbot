// `npm run migrate`: apply SQL migrations. With --kb, also import the knowledge base if none is active;
// with --seed, also run the seed (admin user, and demo data when SEED_DEMO_DATA=true).
// The Docker "migrate" service runs `node src/cli/migrate.js --kb --seed` before the app and worker start.

import { loadEnv } from "../config/env.js";
import { loadBrand } from "../config/brand.js";
import { createLogger } from "../logger.js";
import { createPool } from "../db/pool.js";
import { migrate } from "../db/migrate.js";
import { activeBuild, buildKnowledgeBase } from "../kb/store.js";
import { seed } from "./seed.js";

const env = loadEnv();
const logger = createLogger(env, "migrate");
const pool = createPool(env, logger);
try {
  const applied = await migrate(pool, logger);
  logger.info({ applied: applied.length }, "migrations up to date");
  if (process.argv.includes("--kb") && !(await activeBuild(pool))) {
    const brand = loadBrand(env.BRAND_FILE);
    await buildKnowledgeBase(pool, { markdownDir: env.KNOWLEDGE_DIR, brandName: brand.name, logger });
  }
  if (process.argv.includes("--seed")) await seed(pool, env, logger);
} catch (err) {
  logger.error({ err }, "migrate failed");
  process.exitCode = 1;
} finally {
  await pool.end();
}
