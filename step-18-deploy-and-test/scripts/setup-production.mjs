import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One-time setup of the PRODUCTION environment on YOUR Cloudflare account and a SEPARATE Neon
 * branch, then a deploy. You run it, so every change to your accounts is made by you:
 *
 *   node scripts/setup-production.mjs
 *
 * Before you run it, create a Neon branch called `production` (Neon console -> Branches) and put
 * these two lines in .dev.vars (this step's folder; the file is gitignored):
 *
 *   NEON_DATABASE_URL_PRODUCTION="<connection string of the OWNER role on the production branch>"
 *   NEON_CONNECTOR_URL_PRODUCTION="<connection string of the stockroom_app role on the production branch>"
 *
 * The script (1) creates the production D1 database and puts its id in wrangler.jsonc, (2) applies
 * the auth migration to it, (3) creates the four production queues, (4) runs the numbered Neon
 * migrations on the production branch, (5) builds the widgets and deploys the production Worker,
 * and (6) sets three secrets: two random ones it makes itself, and the Neon CONNECTOR url from
 * .dev.vars. Nothing secret is printed. Safe to run again: steps that already exist are skipped.
 *
 * Production never shares a database, a queue, a secret or a Neon branch with staging.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" };
const DB = "learn-mcp-step-18-auth";

function run(args, { input, allowFail = false, show = true } = {}) {
  const result = spawnSync(process.execPath, [wrangler, ...args], { cwd: root, env, input, encoding: "utf8" });
  const out = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (show) console.log(out.trim());
  if (result.status !== 0 && !allowFail) {
    console.error(`\nFAILED: wrangler ${args.join(" ")}`);
    process.exit(1);
  }
  return { ok: result.status === 0, out };
}

function devVar(name) {
  if (process.env[name]) return process.env[name];
  try {
    const text = readFileSync(path.join(root, ".dev.vars"), "utf8");
    const match = new RegExp(`^\\s*${name}\\s*=\\s*["']?([^"'\\r\\n]+)["']?\\s*$`, "m").exec(text);
    return match?.[1];
  } catch {
    return undefined;
  }
}

const ownerUrl = devVar("NEON_DATABASE_URL_PRODUCTION");
const connectorUrl = devVar("NEON_CONNECTOR_URL_PRODUCTION");
if (!ownerUrl || !connectorUrl) {
  console.error(
    "Missing Neon connection strings for PRODUCTION. Create a Neon branch called `production`, then add to .dev.vars:\n" +
      '  NEON_DATABASE_URL_PRODUCTION="postgresql://<owner role>@...neon.tech/neondb?sslmode=require"\n' +
      '  NEON_CONNECTOR_URL_PRODUCTION="postgresql://stockroom_app:...@...neon.tech/neondb?sslmode=require"',
  );
  process.exit(1);
}
if (ownerUrl === connectorUrl) {
  console.error("The owner and connector strings are the same. They must be two different roles.");
  process.exit(1);
}

// 1. The D1 database
const configPath = path.join(root, "wrangler.jsonc");
let config = readFileSync(configPath, "utf8");
if (config.includes("<d1-id-for-production>")) {
  console.log("\n== 1. Creating the production D1 database");
  const created = run(["d1", "create", DB], { allowFail: true });
  let id = /"?database_id"?\s*[=:]\s*"([0-9a-f-]{36})"/.exec(created.out)?.[1];
  if (!id) {
    const list = run(["d1", "list", "--json"], { show: false });
    id = JSON.parse(list.out.slice(list.out.indexOf("[")) || "[]").find((d) => d.name === DB)?.uuid;
  }
  if (!id) {
    console.error("Could not find the D1 database id. Run `wrangler d1 list` and paste it into wrangler.jsonc.");
    process.exit(1);
  }
  config = config.replace("<d1-id-for-production>", id);
  writeFileSync(configPath, config);
  console.log(`D1 id ${id} written to wrangler.jsonc`);
} else {
  console.log("\n== 1. D1 id already in wrangler.jsonc, skipping");
}

// 2. Auth tables
console.log("\n== 2. Applying the auth migration to the remote production D1 database");
run(["d1", "migrations", "apply", DB, "--remote", "--env", "production"]);

// 3. Queues
console.log("\n== 3. Creating the production queues");
for (const q of ["order-imports", "order-imports-dlq", "sales-events", "sales-events-dlq"]) {
  const r = run(["queues", "create", q], { allowFail: true, show: false });
  console.log(`${q}: ${r.ok ? "created" : /already exists/i.test(r.out) ? "already exists" : "see message: " + r.out.trim().split("\n").pop()}`);
}

// 4. Neon migrations on the production branch
console.log("\n== 4. Running the Neon migrations on the PRODUCTION branch");
const migrate = spawnSync(process.execPath, [path.join(root, "scripts", "migrate-env.mjs"), "production"], { cwd: root, stdio: "inherit", env });
if (migrate.status !== 0) {
  console.error("The Neon migration failed. Fix it, then run this script again.");
  process.exit(1);
}

// 5. Deploy (builds the widgets first)
console.log("\n== 5. Building the widgets and deploying production");
const build = spawnSync(process.execPath, [path.join(root, "scripts", "build-widgets.mjs")], { cwd: root, env, stdio: "inherit" });
if (build.status !== 0) process.exit(1);
run(["deploy", "--env", "production"]);

// 6. Secrets
console.log("\n== 6. Setting the production secrets (not printed)");
const put = (name, value) => {
  const r = run(["secret", "put", name, "--env", "production"], { input: value, allowFail: true, show: false });
  console.log(`${name}: ${r.ok ? "set" : "FAILED: " + r.out.trim().split("\n").pop()}`);
};
put("BETTER_AUTH_SECRET", crypto.randomBytes(32).toString("hex"));
put("REQUEST_STATE_SECRET", crypto.randomBytes(32).toString("hex"));
put("NEON_DATABASE_URL", connectorUrl);

console.log("\nDone. Production URL: https://learn-mcp-step-18.<your-subdomain>.workers.dev");
console.log("Check it with: node scripts/smoke.mjs <that url, without /mcp>");
