import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { devVars } from "./load-env.mjs";

/**
 * Runs the numbered migrations on ONE environment's database.
 *
 *   npm run db:migrate:staging
 *   npm run db:migrate:production
 *
 * Reads the OWNER role's connection string from NEON_DATABASE_URL_STAGING or
 * NEON_DATABASE_URL_PRODUCTION (environment or .dev.vars) and hands it to the normal
 * migrate script. Staging and production are different Neon branches, so a migration is
 * tried on staging first and reaches production only after the release checklist.
 * A dedicated tenant database is migrated the same way: npm run db:migrate:all.
 */

const stepRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const environment = process.argv[2];
if (!["staging", "production"].includes(environment ?? "")) {
  console.error("Usage: node scripts/migrate-env.mjs staging|production");
  process.exit(1);
}

const variable = `NEON_DATABASE_URL_${environment.toUpperCase()}`;
const url = { ...(await devVars(stepRoot)), ...process.env }[variable];
if (!url) {
  console.error(`${variable} is not set. Add it to .dev.vars (owner role connection string for that environment's branch).`);
  process.exit(1);
}

console.log(`Migrating ${environment}...`);
const result = spawnSync(process.execPath, [path.join(stepRoot, "scripts", "migrate.mjs"), ...process.argv.slice(3)], {
  stdio: "inherit",
  env: { ...process.env, NEON_DATABASE_URL: url },
});
process.exit(result.status ?? 1);