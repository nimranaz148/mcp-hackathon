/**
 * The tenant module: turns a verified token into "who is calling, for which
 * company, with what role".
 *
 * Three rules from step 7 onward start here:
 *  - the company comes from the verified token, never from a tool argument;
 *  - membership and role are re-read from D1 on every request, so a removal or
 *    demotion takes effect on the next call;
 *  - every key and row is prefixed with the company, built by `orgPrefix`.
 */

/** What a member may do inside their company. */
export type Role = "member" | "admin";

/** The signed-in caller, resolved for one request. */
export type Tenant = {
  userId: string;
  orgId: string;
  role: Role;
};

/**
 * Resolves the caller from the access token's claims.
 *
 * `sub` is the user id. `org_id` is the company claim this server adds when it
 * issues a token (see customAccessTokenClaims in auth.ts). The claim is only a
 * hint: the membership row decides, and if the row is gone this returns null,
 * which the /mcp wrapper turns into a 403.
 */
export async function resolveTenant(
  env: Env,
  claims: { sub?: unknown; org_id?: unknown },
): Promise<Tenant | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  if (!userId) return null;

  const claimedOrgId =
    typeof claims.org_id === "string" && claims.org_id.length > 0 ? claims.org_id : undefined;

  // A token without an org claim (for example one issued before the claim
  // existed) falls back to the user's first membership. The company still comes
  // from our database, never from the request body.
  const row = claimedOrgId
    ? await env.AUTH_DB.prepare(
        "select organizationId, role from member where userId = ? and organizationId = ? limit 1",
      )
        .bind(userId, claimedOrgId)
        .first<{ organizationId: string; role: string }>()
    : await env.AUTH_DB.prepare(
        "select organizationId, role from member where userId = ? order by createdAt asc limit 1",
      )
        .bind(userId)
        .first<{ organizationId: string; role: string }>();

  if (row === null) return null;

  return {
    userId,
    orgId: row.organizationId,
    // The organization plugin also has an `owner` role; owners and admins may
    // do the same administrative things here, so only `member` is limited.
    role: row.role === "member" ? "member" : "admin",
  };
}

/** True when the caller may use admin-only tools. */
export function isAdmin(tenant: Tenant): boolean {
  return tenant.role === "admin";
}

/**
 * The prefix for everything that belongs to one user in one company.
 *
 * Every KV key, cache entry and Durable Object name is built from this, so two
 * companies can never collide even when they use the same ids.
 */
export function orgPrefix(tenant: Tenant): string {
  return `org:${tenant.orgId}:user:${tenant.userId}:`;
}
