import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, databaseUrl } from "./load-env.mjs";

/**
 * Registers (or re-routes) a company in the tenant directory, in the SHARED
 * database. Run with the owner role: the connector role the Worker uses may only
 * read the directory.
 *
 *   npm run db:tenant -- --org <orgId>                                   # shared tier
 *   npm run db:tenant -- --org <orgId> --tier enterprise --binding HYPERDRIVE_ACME
 *
 * `--binding` names the Hyperdrive config in wrangler.jsonc that points at the
 * company's own Neon database. Create that database and run db:migrate:all first.
 */

const stepRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const orgId = arg("org");
const tier = arg("tier") ?? "shared";
const binding = tier === "enterprise" ? arg("binding") : null;

if (!orgId) {
  console.error("Usage: npm run db:tenant -- --org <orgId> [--tier shared|enterprise --binding HYPERDRIVE_<COMPANY>]");
  process.exit(1);
}
if (tier !== "shared" && tier !== "enterprise") {
  console.error(`Unknown tier "${tier}". Use shared or enterprise.`);
  process.exit(1);
}
if (tier === "enterprise" && !/^HYPERDRIVE_[A-Z0-9_]+$/.test(binding ?? "")) {
  console.error("An enterprise company needs --binding HYPERDRIVE_<COMPANY> (capital letters, digits, underscores).");
  process.exit(1);
}

const { client, close } = await connect(await databaseUrl(stepRoot));
try {
  // Row-level security is forced on the directory, so the company is set for
  // this one transaction, exactly as the Worker does.
  await client.query("begin");
  await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    `insert into public.tenants (org_id, tier, db_binding) values ($1, $2, $3)
     on conflict (org_id) do update set tier = excluded.tier, db_binding = excluded.db_binding`,
    [orgId, tier, binding],
  );
  await client.query("commit");
  console.log(`Registered ${orgId} as ${tier}${binding ? ` (${binding})` : ""}.`);
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  close();
}
