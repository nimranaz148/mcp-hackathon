/**
 * The tenant router: the one place that turns "this company" into "this database".
 *
 * Shared-tier companies use the shared database (through Hyperdrive when it is
 * bound, otherwise the plain Neon URL), and row-level security keeps them apart.
 * An enterprise company has its own Neon database behind its own Hyperdrive
 * config; `public.tenants` names the binding. Tools never see any of this: they
 * call `forTenant(env, tenant, ...)` and the router picks the connection.
 */

/** How a company's data is kept apart from everyone else's. */
export type Tier = "shared" | "enterprise";

/** What the router needs to know about a company. */
export type TenantRoute = {
  tier: Tier;
  /** Name of the Hyperdrive binding for a dedicated database, null for shared. */
  dbBinding: string | null;
};

export const SHARED_ROUTE: TenantRoute = { tier: "shared", dbBinding: null };

/**
 * A binding name comes from our own `tenants` table, never from a tool argument,
 * but it is still checked: it must look like one of our Hyperdrive bindings, so a
 * bad row cannot point a company at an unrelated binding (a secret, say).
 */
const BINDING_NAME = /^HYPERDRIVE_[A-Z0-9_]+$/;

type HyperdriveLike = { connectionString: string };

/** Returns the connection string for a route, or throws with a fix-it message. */
export function connectionStringFor(env: Env, dbBinding: string | null): string {
  if (dbBinding !== null) {
    if (!BINDING_NAME.test(dbBinding)) {
      throw new Error(`Refusing to use "${dbBinding}": a dedicated database binding must be named HYPERDRIVE_<COMPANY>.`);
    }
    const bound = (env as unknown as Record<string, HyperdriveLike | undefined>)[dbBinding];
    if (!bound?.connectionString) {
      // Never fall back to the shared database: that would put an enterprise
      // company's rows in the shared tables.
      throw new Error(`The dedicated database binding ${dbBinding} is not configured on this Worker.`);
    }
    return bound.connectionString;
  }

  if (env.HYPERDRIVE?.connectionString) return env.HYPERDRIVE.connectionString;

  const url = env.NEON_DATABASE_URL;
  if (!url) {
    throw new Error(
      "NEON_DATABASE_URL is not set. Add it to .dev.vars for local runs and with `wrangler secret put NEON_DATABASE_URL` for the deployed Worker.",
    );
  }
  return url;
}

/** Turns a `public.tenants` row into a route. No row means a shared-tier company. */
export function routeFromRow(row: { tier: string; db_binding: string | null } | undefined): TenantRoute {
  if (row === undefined) return SHARED_ROUTE;
  if (row.tier === "enterprise") {
    if (row.db_binding === null) {
      throw new Error("An enterprise company must name its database binding.");
    }
    return { tier: "enterprise", dbBinding: row.db_binding };
  }
  return SHARED_ROUTE;
}

/**
 * Looks up a company's route in the directory, which lives in the shared
 * database. The directory is protected by row-level security too, so the company
 * is set for the one transaction before the read.
 */
export async function lookupRoute(env: Env, orgId: string): Promise<TenantRoute> {
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(connectionStringFor(env, null));
  const [, rows] = (await sql.transaction([
    sql`select set_config('app.tenant_id', ${orgId}, true)`,
    sql`select tier, db_binding from public.tenants where org_id = ${orgId}`,
  ])) as [unknown, { tier: string; db_binding: string | null }[]];
  return routeFromRow(rows[0]);
}
