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

import { z } from "zod";
import { lookupRoute, SHARED_ROUTE, type TenantRoute, type Tier } from "./router";

export type { Tier } from "./router";

/** What a member may do inside their company. */
export type Role = "member" | "admin";

/**
 * The signed-in caller, resolved once per request and handed to every tool,
 * resource and prompt. Nothing in it comes from tool input.
 */
export type Tenant = {
  userId: string;
  orgId: string;
  role: Role;
  /** How this company's data is kept apart (see TENANCY.md). */
  tier: Tier;
  /** The Hyperdrive binding of a dedicated database; null for shared companies. */
  dbBinding: string | null;
};

/** Finds a company's route. Injected in tests so they need no database. */
export type RouteLookup = (env: Env, orgId: string) => Promise<TenantRoute>;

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
  routeOf: RouteLookup = lookupRoute,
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

  // The tier decides which database the company's queries reach. It is looked
  // up here, once, so no tool has to know it (and no lookup failure is silent:
  // a company we cannot route is refused, never sent to the shared tables).
  const route = (await routeOf(env, row.organizationId)) ?? SHARED_ROUTE;

  return {
    userId,
    orgId: row.organizationId,
    // The organization plugin also has an `owner` role; owners and admins may
    // do the same administrative things here, so only `member` is limited.
    role: row.role === "member" ? "member" : "admin",
    tier: route.tier,
    dbBinding: route.dbBinding,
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

/** The part of a tenant the naming helpers need. */
type TenantIds = Pick<Tenant, "orgId" | "userId">;

/**
 * A company-scoped KV key: `org:<orgId>:<part>[:<part>...]`.
 *
 * The company is always the first segment, so two companies can never share an
 * entry. A part may not be empty or contain `:`, because that would let a value
 * slip into another segment (an id of `a:user:b` would otherwise forge one).
 */
export function tenantKey(ctx: Pick<Tenant, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part.");
  for (const part of parts) {
    if (part.length === 0 || part.includes(":")) {
      throw new Error(`Invalid key part "${part}": it must be non-empty and contain no ":".`);
    }
  }
  return `org:${ctx.orgId}:${parts.join(":")}`;
}

/**
 * A Durable Object name built from the verified company and user, never from tool
 * input: `org:<orgId>:user:<userId>`, or `org:<orgId>` for company-wide state.
 */
export function tenantObjectName(ctx: TenantIds, scope: "user" | "company" = "user"): string {
  return scope === "company" ? `org:${ctx.orgId}` : `org:${ctx.orgId}:user:${ctx.userId}`;
}

/**
 * The tenant that travels with every queue message, Workflow run, task and event.
 *
 * Background work can run long after the request that started it, so the handler
 * re-checks the company, user and their current membership before touching data.
 */
export const TenantEnvelopeSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
});
export type TenantEnvelope = z.infer<typeof TenantEnvelopeSchema>;

/** Builds the envelope for work started by this request. */
export function newEnvelope(ctx: TenantIds, requestId: string = crypto.randomUUID()): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}

/** Validates an envelope that arrived from a queue, a Workflow or an event. */
export function parseEnvelope(value: unknown): TenantEnvelope {
  return TenantEnvelopeSchema.parse(value);
}
