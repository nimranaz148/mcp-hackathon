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
 * NO QUERY IS EVER BUILT FROM MODEL INPUT. Every query below is written here, in
 * code, and takes parameters. There is no "run this SQL" tool, in this step or
 * any later one.
 */

/** Reads the connection string, or fails loudly with a message that says how to fix it. */
function connectionString(env: Env): string {
  // The binding is a secret, so it is absent in a fresh clone and in tests.
  const url = env.NEON_DATABASE_URL;
  if (!url) {
    throw new Error(
      "NEON_DATABASE_URL is not set. Add it to .dev.vars for local runs and with `wrangler secret put NEON_DATABASE_URL` for the deployed Worker.",
    );
  }
  return url;
}

/**
 * Runs one parameterized query and returns its rows.
 *
 * `$1`, `$2`, … are placeholders and `params` are the values, which is what
 * makes this safe: Postgres never parses a parameter as SQL, so a customer name
 * containing a quote or a `;` is just a customer name.
 */
export async function query<T>(env: Env, text: string, params: unknown[] = []): Promise<T[]> {
  // Imported lazily so a request that never touches the database (a discovery
  // document, the sign-in page) does not pay for the driver at all.
  const { neon } = await import("@neondatabase/serverless");
  const rows = await neon(connectionString(env)).query(text, params);
  return rows as T[];
}
