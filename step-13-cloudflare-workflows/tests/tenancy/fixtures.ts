import { env } from "cloudflare:workers";
import { SHARED_ROUTE, type TenantRoute } from "../../src/router";
import type { RouteLookup } from "../../src/tenant";

/**
 * Two companies for the cross-tenant suite: "Shared Co" (shared tables with
 * row-level security) and "Dedicated Co" (its own database). Both are rows in the
 * local D1 database, which is all the no-database tests need.
 */

export const DEDICATED_BINDING = "HYPERDRIVE_DEDICATED_CO";

/** Routes by company id from a fixed map, so tests need no Neon database. */
export function routeLookup(routes: Record<string, TenantRoute>): RouteLookup {
  return async (_env, orgId) => routes[orgId] ?? SHARED_ROUTE;
}

export type Seeded = { orgId: string; userId: string; email: string };

/** Creates a company with no members. */
export async function seedCompany(label: string): Promise<string> {
  const orgId = `org-${label}-${crypto.randomUUID()}`;
  await env.AUTH_DB.prepare("insert into organization (id, name, slug, createdAt) values (?, ?, ?, ?)")
    .bind(orgId, label, `${label}-${orgId}`.toLowerCase(), Date.now())
    .run();
  return orgId;
}

/** Creates a user and makes them a member of a company. */
export async function seedMember(orgId: string, role: string): Promise<Seeded> {
  const userId = `user-${crypto.randomUUID()}`;
  const email = `${userId}@example.com`;
  const now = Date.now();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      'insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values (?, ?, ?, 0, ?, ?)',
    ).bind(userId, `Person ${userId.slice(5, 9)}`, email, now, now),
    env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    ).bind(`member-${crypto.randomUUID()}`, orgId, userId, role, now),
  ]);
  return { orgId, userId, email };
}
