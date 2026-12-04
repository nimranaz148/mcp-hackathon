/**
 * The Postgres connection, for business data only.
 *
 * Auth data stays in D1 (see auth.ts). Everything a customer sells, buys or asks
 * about lives here, in Neon, because the questions users ask are joins, filters
 * and totals, and SQL answers those exactly.
 *
 * The driver is `@neondatabase/serverless` over HTTP: one request per query, no
 * socket that has to survive between requests. Which database a company's queries
 * reach (the shared one, or an enterprise company's own) is decided by the tenant
 * router in router.ts, so nothing in this file or in any tool knows the tier.
 *
 * NO QUERY IS EVER BUILT FROM MODEL INPUT. Every query is written in code and
 * takes parameters. There is no "run this SQL" tool, in this step or any later one.
 */
import { connectionStringFor, type TenantRoute } from "./router";
import { span } from "./trace";

/** The part of a tenant the data layer needs: which company, and where its data is. */
export type TenantDb = { orgId: string } & Pick<TenantRoute, "dbBinding">;

/** Runs one parameterized query on the shared database and returns its rows. */
export async function query<T>(env: Env, text: string, params: unknown[] = []): Promise<T[]> {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(connectionStringFor(env, null));
  const rows = await sql.query(text, params);
  return rows as T[];
}

/**
 * Runs a group of queries in a single Postgres transaction, scoped to one
 * company, on that company's database.
 *
 * The first statement sets `app.tenant_id` for the transaction (transaction-local,
 * so it cannot leak to the next request on a pooled connection), and every later
 * statement runs under the row-level security policies. This is the only place
 * that may set the tenant: tools pass in the tenant resolved from the token,
 * never a company id from their arguments.
 *
 * `build` receives the transaction-scoped query function and must return the list
 * of queries to run (each a NeonQueryPromise). It must be synchronous: the
 * transaction is submitted as one batch over HTTP.
 */
export async function forTenant<T = unknown[]>(
  env: Env,
  tenant: TenantDb,
  build: (tx: {
    (strings: TemplateStringsArray, ...params: any[]): any;
    query(text: string, params?: unknown[]): any;
    unsafe(rawSQL: string): any;
  }) => any[],
): Promise<T> {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(connectionStringFor(env, tenant.dbBinding));

  const txQueries = build(sql as any);
  const all = [sql`select set_config('app.tenant_id', ${tenant.orgId}, true)`, ...txQueries];

  const results = await span("db.transaction", { org: tenant.orgId }, () => sql.transaction(all as any));
  // Drop the set_config result (first).
  return (results as any[]).slice(1) as T;
}
