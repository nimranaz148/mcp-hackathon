import { z } from "zod";

/**
 * The tenant module: who is calling, for which company, with what role.
 *
 * The company comes ONLY from the verified token; membership and role are re-read from
 * D1 on every request, so a removal or demotion takes effect on the next call. In
 * Stockroom Inventory a `member` is **staff** and an `admin` is a **manager**: managers
 * approve purchase orders, edit the playbook, invite and remove people.
 */

export type Role = "member" | "admin";

export type Tenant = { userId: string; orgId: string; role: Role };

export async function resolveTenant(env: Env, claims: { sub?: unknown; org_id?: unknown }): Promise<Tenant | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  if (!userId) return null;
  const claimed = typeof claims.org_id === "string" && claims.org_id.length > 0 ? claims.org_id : undefined;

  const row = claimed
    ? await env.AUTH_DB.prepare("select organizationId, role from member where userId = ? and organizationId = ? limit 1")
        .bind(userId, claimed)
        .first<{ organizationId: string; role: string }>()
    : await env.AUTH_DB.prepare("select organizationId, role from member where userId = ? order by createdAt asc limit 1")
        .bind(userId)
        .first<{ organizationId: string; role: string }>();
  if (row === null) return null;

  // The organization plugin also has an `owner` role: owners and admins are managers.
  return { userId, orgId: row.organizationId, role: row.role === "member" ? "member" : "admin" };
}

/** True for managers. */
export const isAdmin = (tenant: Pick<Tenant, "role">): boolean => tenant.role === "admin";

/** A Durable Object name from the verified company and user, never from tool input. */
export function tenantObjectName(ctx: Pick<Tenant, "orgId" | "userId">, scope: "user" | "company" = "user"): string {
  return scope === "company" ? `org:${ctx.orgId}` : `org:${ctx.orgId}:user:${ctx.userId}`;
}

export const TenantEnvelopeSchema = z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) });
export type TenantEnvelope = z.infer<typeof TenantEnvelopeSchema>;