import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Sets up Stripe TEST mode for the STAGING Worker, once:
 *   1. makes the Pro and Business products and monthly prices (reuses them if they exist),
 *   2. makes the webhook endpoint for the staging Worker (and a fresh signing secret),
 *   3. sends STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET straight to Cloudflare as Worker
 *      secrets (they are never printed),
 *   4. writes the two price ids into the staging vars of wrangler.jsonc, and sets
 *      DEFAULT_PLAN to "free" so a company starts on Free and the upgrade is a real change.
 *
 * Put your Stripe TEST secret key in .dev.vars first:   STRIPE_SECRET_KEY="sk_test_..."
 * Then:  node scripts/stripe-setup.mjs
 *
 * It refuses any key that is not a test-mode key, so it cannot touch real money.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STAGING_URL = "https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev";
const WEBHOOK_URL = `${STAGING_URL}/stripe/webhook`;
const EVENTS = ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"];
const PRODUCTS = [
  { id: "pro", name: "Stockroom Pro", cents: 4900, lookup: "stockroom_pro_monthly" },
  { id: "business", name: "Stockroom Business", cents: 19900, lookup: "stockroom_business_monthly" },
];

function readKey() {
  if (process.env.STRIPE_SECRET_KEY) return process.env.STRIPE_SECRET_KEY.trim();
  const file = path.join(root, ".dev.vars");
  if (!existsSync(file)) return "";
  const line = readFileSync(file, "utf8").split(/\r?\n/).find((l) => /^\s*STRIPE_SECRET_KEY\s*=/.test(l));
  return line ? line.split("=").slice(1).join("=").trim().replace(/^["']|["']$/g, "") : "";
}

const key = readKey();
if (!key) {
  console.error('STRIPE_SECRET_KEY is not set. Add this line to .dev.vars:  STRIPE_SECRET_KEY="sk_test_..."');
  process.exit(1);
}
if (!key.startsWith("sk_test_")) {
  console.error("That is not a Stripe TEST secret key (it must start with sk_test_). Stopping: this script never uses live keys.");
  process.exit(1);
}

async function stripe(method, endpoint, params) {
  const url = new URL(`https://api.stripe.com/v1/${endpoint}`);
  const init = { method, headers: { authorization: `Bearer ${key}` } };
  if (method === "GET" && params) for (const [k, v] of params) url.searchParams.append(k, v);
  if (method !== "GET" && params) {
    init.body = new URLSearchParams(params);
    init.headers["content-type"] = "application/x-www-form-urlencoded";
  }
  const response = await fetch(url, init);
  const body = await response.json();
  if (!response.ok) throw new Error(`Stripe ${method} ${endpoint}: ${response.status} ${body.error?.message ?? ""}`);
  return body;
}

const prices = {};
console.log("== 1. Products and prices (test mode)");
for (const p of PRODUCTS) {
  const found = await stripe("GET", "prices", [["lookup_keys[]", p.lookup], ["active", "true"]]);
  if (found.data.length > 0) {
    prices[p.id] = found.data[0].id;
    console.log(`   ${p.name}: already exists (${prices[p.id]})`);
    continue;
  }
  const product = await stripe("POST", "products", [["name", p.name]]);
  const price = await stripe("POST", "prices", [
    ["product", product.id],
    ["currency", "usd"],
    ["unit_amount", String(p.cents)],
    ["recurring[interval]", "month"],
    ["lookup_key", p.lookup],
  ]);
  prices[p.id] = price.id;
  console.log(`   ${p.name}: created (${price.id})`);
}

console.log("\n== 2. Webhook endpoint");
const existing = await stripe("GET", "webhook_endpoints", [["limit", "100"]]);
for (const e of existing.data.filter((x) => x.url === WEBHOOK_URL)) {
  await stripe("DELETE", `webhook_endpoints/${e.id}`);
  console.log(`   removed an old endpoint (${e.id}) so a fresh signing secret can be made`);
}
const endpoint = await stripe("POST", "webhook_endpoints", [["url", WEBHOOK_URL], ...EVENTS.map((e) => ["enabled_events[]", e])]);
console.log(`   created ${endpoint.id} for ${WEBHOOK_URL}`);

console.log("\n== 3. Worker secrets (sent to Cloudflare, not printed)");
const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
for (const [name, value] of [["STRIPE_SECRET_KEY", key], ["STRIPE_WEBHOOK_SECRET", endpoint.secret]]) {
  const r = spawnSync(process.execPath, [wrangler, "secret", "put", name, "--env", "staging"], {
    cwd: root,
    input: value,
    encoding: "utf8",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
  });
  console.log(`   ${name}: ${r.status === 0 ? "set" : "FAILED (run it by hand: wrangler secret put " + name + " --env staging)"}`);
}

console.log("\n== 4. wrangler.jsonc (staging vars)");
const configPath = path.join(root, "wrangler.jsonc");
const config = readFileSync(configPath, "utf8")
  .split("\n")
  .map((line) => {
    if (!line.includes(STAGING_URL) || !line.includes('"vars"')) return line;
    return line
      .replace(/("STRIPE_PRICE_PRO":\s*")[^"]*(")/, `$1${prices.pro}$2`)
      .replace(/("STRIPE_PRICE_BUSINESS":\s*")[^"]*(")/, `$1${prices.business}$2`)
      .replace(/("DEFAULT_PLAN":\s*")[^"]*(")/, "$1free$2");
  })
  .join("\n");
writeFileSync(configPath, config);
console.log("   price ids written, DEFAULT_PLAN set to free for staging.");

console.log("\nNext: npm run deploy:staging");
