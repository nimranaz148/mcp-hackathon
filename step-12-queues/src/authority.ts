/**
 * Authority at run time. Background work can run long after the request that started it,
 * so right before a consequential action the handler asks the database, now, whether the
 * user may still do it. The role captured when the work began is never trusted.
 */
export type Authority = { allowed: true; role: string } | { allowed: false; reason: string };

export async function authorityNow(
  env: Pick<Env, "AUTH_DB">,
  orgId: string,
  userId: string,
  allowedRoles: ReadonlySet<string>,
  action: string,
): Promise<Authority> {
  const member = await env.AUTH_DB.prepare("select role from member where organizationId = ? and userId = ? limit 1")
    .bind(orgId, userId)
    .first<{ role: string }>();
  if (member === null) return { allowed: false, reason: `The user who started this ${action} is no longer a member of the company.` };
  if (!allowedRoles.has(member.role)) return { allowed: false, reason: `The user's role (${member.role}) may no longer ${action}.` };
  return { allowed: true, role: member.role };
}