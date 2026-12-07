import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Copies the demo data into YOUR company on the PRODUCTION database. It reads the production
 * OWNER connection string from .dev.vars (NEON_DATABASE_URL_PRODUCTION), hands it to the normal
 * seed script, and prints nothing secret.
 *
 *   node scripts/seed-production.mjs <your-org-id>
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const org = process.argv[2];
if (!org) {
  console.error('Usage: node scripts/seed-production.mjs <your-org-id>\nFind it with: node node_modules/wrangler/bin/wrangler.js d1 execute learn-mcp-step-18-auth --remote --env production --command "select id, name from organization"');
  process.exit(1);
}
const file = path.join(root, ".dev.vars");
const text = existsSync(file) ? readFileSync(file, "utf8") : "";
const url = /^\s*NEON_DATABASE_URL_PRODUCTION\s*=\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(text)?.[1];
if (!url) {
  console.error("NEON_DATABASE_URL_PRODUCTION is not in .dev.vars. Run scripts/neon-production-branch.mjs first.");
  process.exit(1);
}
const result = spawnSync(process.execPath, [path.join(root, "scripts", "seed-my-company.mjs"), org], {
  stdio: "inherit",
  env: { ...process.env, NEON_DATABASE_URL: url },
});
process.exit(result.status ?? 1);