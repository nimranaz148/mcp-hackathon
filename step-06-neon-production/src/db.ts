/**
 * The Postgres connection, for business data only.
 *
 * Auth data stays in D1 (see auth.ts). Everything a customer sells, buys or asks
 * about lives here, in Neon, because the questions users ask are joins, filters
 * and totals, and SQL answers those exactly.
 *
 * The driver is `@neondatabase/serverless` over HTTP. A Worker cannot hold a TCP
 * connection open between requests (it may be frozen or moved at any moment), so
 * a driver that opens a socket would need pooling in front of it (Hyperdrive,
 * step 6). The HTTP driver sends one request per query and needs no connection to
 * survive, which is why it is the right default for a stateless MCP server.
 *
 * In production (step 6+) Hyperdrive can sit in front of Neon for pooled TCP
 * access; when a `HYPERDRIVE` binding is present we prefer its connection
 * string. Otherwise we fall back to `NEON_DATABASE_URL`.
 *
 * NO QUERY IS EVER BUILT FROM MODEL INPUT. Every query below is written here, in
 * code, and takes parameters. There is no "run this SQL" tool, in this step or
 * any later one.
 */

/** Reads the connection string, or fails loudly with a message that says how to fix it. */
function connectionString(env: Env): string {
  // Hyperdrive (when configured) hands us a pooled, cached connection string.
  const hyperdrive = (env as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE;
  if (hyperdrive?.connectionString) {
    return hyperdrive.connectionString;
  }

  const url = env.NEON_DATABASE_URL;
  if (!url) {
    throw new Error(
      "NEON_DATABASE_URL is not set. Add it to .dev.vars for local runs and with `wrangler secret put NEON_DATABASE_URL` for the deployed Worker.",
    );
  }
  return url;
}

/** Runs one parameterized query and returns its rows. */
export async function query<T>(env: Env, text: string, params: unknown[] = []): Promise<T[]> {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(connectionString(env));
  const rows = await sql.query(text, params);
  return rows as T[];
}

/**
 * Runs a group of queries in a single Postgres transaction, scoped to one
 * company.
 *
 * The first statement sets `app.tenant_id` for the transaction (transaction-local,
 * so it cannot leak to the next request on a pooled connection), and every later
 * statement runs under the row-level security policies. This is the only place
 * that may set the tenant: tools pass their org id in, never a company id from
 * their arguments.
 *
 * `build` receives the transaction-scoped query function and must return the list
 * of queries to run (each a NeonQueryPromise). It must be synchronous: the
 * transaction is submitted as one batch over HTTP.
 */
export async function forTenant<T = unknown[]>(
  env: Env,
  orgId: string,
  build: (tx: {
    (strings: TemplateStringsArray, ...params: any[]): any;
    query(text: string, params?: unknown[]): any;
    unsafe(rawSQL: string): any;
  }) => any[],
): Promise<T> {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(connectionString(env));

  const txQueries = build(sql as any);
  const all = [sql`select set_config('app.tenant_id', ${orgId}, true)`, ...txQueries];

  const results = await sql.transaction(all as any);
  // Drop the set_config result (first).
  return (results as any[]).slice(1) as T;
}

/** Runs a transaction without a tenant (for migrations / admin). Prefer forTenant. */
export async function transaction(env: Env, build: (tx: any) => any[]): Promise<any[]> {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(connectionString(env));
  const queries = build(sql);
  return (await sql.transaction(queries)) as any[];
}
