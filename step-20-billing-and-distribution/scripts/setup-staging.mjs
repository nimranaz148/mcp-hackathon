import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One-time setup of the STAGING environment on YOUR Cloudflare account, then a deploy.
 * You run it, so every change to your account is made by you:
 *
 *   node scripts/setup-staging.mjs
 *
 * It (1) creates the staging D1 database and puts its id in wrangler.jsonc, (2) applies the
 * auth migration to it, (3) creates the four queues, (4) builds the widgets and deploys the
 * staging Worker, and (5) sets three secrets: two random ones it generates itself, and the
 * Neon CONNECTOR url, which it reads from ../step-06-neon-production/.dev.vars on your
 * machine (nothing is printed). Safe to run again: steps that already exist are skipped.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" };
const DB = "learn-mcp-step-20-auth-staging";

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

// 1. The D1 database
const configPath = path.join(root, "wrangler.jsonc");
let config = readFileSync(configPath, "utf8");
if (config.includes("<d1-id-for-staging>")) {
  console.log("\n== 1. Creating the D1 database");
  let created = run(["d1", "create", DB], { allowFail: true });
  let id = /"?database_id"?\s*[=:]\s*"([0-9a-f-]{36})"/.exec(created.out)?.[1];
  if (!id) {
    const list = run(["d1", "list", "--json"], { show: false });
    id = JSON.parse(list.out.slice(list.out.indexOf("[")) || "[]").find((d) => d.name === DB)?.uuid;
  }
  if (!id) {
    console.error("Could not find the D1 database id. Run `wrangler d1 list` and paste it into wrangler.jsonc.");
    process.exit(1);
  }
  config = config.replace("<d1-id-for-staging>", id);
  writeFileSync(configPath, config);
  console.log(`D1 id ${id} written to wrangler.jsonc`);
} else {
  console.log("\n== 1. D1 id already in wrangler.jsonc, skipping");
}

// 2. Auth tables
console.log("\n== 2. Applying the auth migration to the remote D1 database");
run(["d1", "migrations", "apply", DB, "--remote", "--env", "staging"]);

// 3. Queues
console.log("\n== 3. Creating the queues");
for (const q of ["order-imports-staging", "order-imports-dlq-staging", "sales-events-staging", "sales-events-dlq-staging"]) {
  const r = run(["queues", "create", q], { allowFail: true, show: false });
  console.log(`${q}: ${r.ok ? "created" : /already exists/i.test(r.out) ? "already exists" : "see message: " + r.out.trim().split("\n").pop()}`);
}

// 4. Deploy (builds the widgets first)
console.log("\n== 4. Building the widgets and deploying staging");
const build = spawnSync(process.execPath, [path.join(root, "scripts", "build-widgets.mjs")], { cwd: root, env, stdio: "inherit" });
if (build.status !== 0) process.exit(1);
run(["deploy", "--env", "staging"]);

// 5. Secrets
console.log("\n== 5. Setting the secrets");
const put = (name, value) => {
  const r = run(["secret", "put", name, "--env", "staging"], { input: value, allowFail: true, show: false });
  console.log(`${name}: ${r.ok ? "set" : "FAILED: " + r.out.trim().split("\n").pop()}`);
  return r.ok;
};
put("BETTER_AUTH_SECRET", crypto.randomBytes(32).toString("hex"));
put("REQUEST_STATE_SECRET", crypto.randomBytes(32).toString("hex"));

let neon;
try {
  const text = readFileSync(path.resolve(root, "..", "step-06-neon-production", ".dev.vars"), "utf8");
  neon = /^\s*NEON_DATABASE_URL\s*=\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(text)?.[1];
} catch {
  // handled below
}
if (neon) put("NEON_DATABASE_URL", neon);
else console.log("NEON_DATABASE_URL: not found in step 06's .dev.vars. Run: node node_modules/wrangler/bin/wrangler.js secret put NEON_DATABASE_URL --env staging");

console.log("\nDone. Your staging URL is printed above (https://learn-mcp-step-20-staging.<your-subdomain>.workers.dev).");
console.log("Check it with: node scripts/smoke.mjs <that url>");
