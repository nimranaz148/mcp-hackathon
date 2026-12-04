import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Runs the numbered migrations on EVERY tenant database: the shared one and each
 * dedicated one, so they all end up the same shape.
 *
 *   npm run db:migrate:all            # apply everything not yet applied, everywhere
 *   npm run db:migrate:all -- --list  # show what would run, change nothing
 *
 * The databases are read from the environment or `.dev.vars`:
 *   NEON_DATABASE_URL                  the shared database
 *   TENANT_DATABASE_URL_<COMPANY>      one per dedicated (enterprise) database
 *
 * Use the OWNER role's connection string for these (the one that may change the
 * schema), never the connector role the Worker uses.
 */

const stepRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readDevVars() {
  const values = {};
  try {
    const text = await readFile(path.join(stepRoot, ".dev.vars"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
    }
  } catch {
    // No .dev.vars: only the process environment is used.
  }
  return values;
}

const source = { ...(await readDevVars()), ...process.env };
const targets = Object.entries(source)
  .filter(([name, value]) => (name === "NEON_DATABASE_URL" || name.startsWith("TENANT_DATABASE_URL_")) && value)
  .sort(([a], [b]) => a.localeCompare(b));

if (targets.length === 0) {
  console.error("No databases found. Set NEON_DATABASE_URL (and TENANT_DATABASE_URL_<COMPANY> for each dedicated database).");
  process.exit(1);
}

let failed = 0;
for (const [name, url] of targets) {
  console.log(`\n=== ${name} ===`);
  const result = spawnSync(process.execPath, [path.join(stepRoot, "scripts", "migrate.mjs"), ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, NEON_DATABASE_URL: url },
  });
  if (result.status !== 0) {
    failed += 1;
    console.error(`${name}: migration failed.`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} of ${targets.length} database(s) failed. Fix them and run again; finished ones are skipped.`);
  process.exit(1);
}
console.log(`\nAll ${targets.length} database(s) are up to date.`);
