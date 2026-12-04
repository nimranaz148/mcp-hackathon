import { span } from "./trace";

/**
 * The Postgres connection, for business data only (auth data stays in D1).
 *
 * Every query goes through `forTenant`: one transaction that first sets the company with
 * `set_config('app.tenant_id', $1, true)` (transaction-local, so it cannot leak to the
 * next request) and then runs the tool's queries under forced row-level security. No
 * query is ever built from model input: every statement is written in code and takes
 * parameters.
 */

function connectionString(env: Env): string {
  if (env.HYPERDRIVE?.connectionString) return env.HYPERDRIVE.connectionString;
  if (!env.NEON_DATABASE_URL) {
    throw new Error("NEON_DATABASE_URL is not set. Add it to .dev.vars for local runs and with `wrangler secret put NEON_DATABASE_URL` for a deployed Worker.");
  }
  return env.NEON_DATABASE_URL;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function forTenant<T = unknown[]>(
  env: Env,
  tenant: { orgId: string },
  build: (tx: {
    (strings: TemplateStringsArray, ...params: any[]): any;
    query(text: string, params?: unknown[]): any;
  }) => any[],
): Promise<T> {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(connectionString(env));
  const queries = build(sql as any);
  const all = [sql`select set_config('app.tenant_id', ${tenant.orgId}, true)`, ...queries];
  const results = await span("db.transaction", { org: tenant.orgId }, () => sql.transaction(all as any));
  return (results as any[]).slice(1) as T;
}
/* eslint-enable @typescript-eslint/no-explicit-any */