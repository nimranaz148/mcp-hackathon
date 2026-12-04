import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, databaseUrl } from "./load-env.mjs";

/**
 * Read-only: which email belongs to which company on STAGING, and how many orders each
 * company has. Prints no secrets.
 *
 *   node scripts/who.mjs
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" };

const sql = `select u.email as email, o.name as company, o.id as org_id, m.role as role from member m join organization o on o.id = m.organizationId join "user" u on u.id = m.userId order by u.email`;
const q = spawnSync(process.execPath, [wrangler, "d1", "execute", "learn-mcp-step-20-auth-staging", "--remote", "--env", "staging", "--json", "--command", sql], { cwd: root, env, encoding: "utf8" });
let rows;
try {
  rows = JSON.parse(q.stdout.slice(q.stdout.indexOf("[")))[0].results;
} catch {
  console.error("Could not read the staging auth database:", q.stdout, q.stderr);
  process.exit(1);
}

const { client, close } = await connect(await databaseUrl(root));
try {
  console.log("email".padEnd(38), "company".padEnd(26), "role".padEnd(7), "orders");
  for (const r of rows) {
    await client.query("begin");
    await client.query("select set_config('app.tenant_id', $1, true)", [r.org_id]);
    const { rows: n } = await client.query("select count(*)::int as n from sales.orders where org_id = $1", [r.org_id]);
    await client.query("rollback");
    console.log(String(r.email).padEnd(38), String(r.company).padEnd(26), String(r.role).padEnd(7), n[0].n);
  }
} finally {
  close();
}
