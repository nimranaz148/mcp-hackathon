import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Loads demo data for the company a person signed up with, on STAGING.
 *
 *   node scripts/demo-setup.mjs you@example.com
 *
 * 1. finds the company of that email in the staging D1 database (read only),
 * 2. copies the sample sales data into it (npm run db:seed),
 * 3. loads sample sales policies and product descriptions with the test embedder (npm run embed).
 *
 * Run it AFTER signing in once through Claude or ChatGPT (that creates the company).
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" };
const email = (process.argv[2] ?? "").trim().toLowerCase();
if (!/^[^@\s]+@[^@\s]+$/.test(email)) {
  console.error("Usage: node scripts/demo-setup.mjs you@example.com");
  process.exit(1);
}

const sql = `select o.id as id, o.name as name, m.role as role from member m join organization o on o.id = m.organizationId join "user" u on u.id = m.userId where lower(u.email) = '${email.replace(/'/g, "''")}'`;
const q = spawnSync(process.execPath, [wrangler, "d1", "execute", "learn-mcp-step-20-auth-staging", "--remote", "--env", "staging", "--json", "--command", sql], { cwd: root, env, encoding: "utf8" });
const out = `${q.stdout}`;
let rows = [];
try {
  rows = JSON.parse(out.slice(out.indexOf("[")))[0].results;
} catch {
  console.error("Could not read the staging database:\n", out, q.stderr);
  process.exit(1);
}
if (rows.length === 0) {
  console.error(`No company found for ${email}. Sign in once through Claude or ChatGPT first, using that email.`);
  process.exit(1);
}
console.log(`Company: ${rows.map((r) => `${r.name} (${r.role})`).join(", ")}`);
const orgId = rows[0].id;

const run = (label, script, args) => {
  console.log(`\n== ${label}`);
  const r = spawnSync(process.execPath, [path.join(root, "scripts", script), ...args], { cwd: root, env, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`${label} failed.`);
    process.exit(1);
  }
};
run("Sample sales data", "seed-my-company.mjs", [orgId]);
run("Sample policies and product descriptions (pack a)", "embed.mjs", ["--org", orgId, "--pack", "a"]);
console.log("\nDone. In Claude try: 'show me our recent orders', 'how is the business doing?', 'how much discount can I give?'");