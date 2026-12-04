/**
 * Authority at run time.
 *
 * Background work (a queue consumer, a Workflow) can run long after the request
 * that started it, and the person may have been removed or demoted since. So before
 * each consequential action it asks the database NOW, and never trusts the role
 * captured when the work began.
 */

/**
 * The person's current role in the company, or null if they are not a member or their role
 * grants nothing here. Only the roles this app knows are mapped: an unknown role (a viewer,
 * a role added later) gets no access rather than being treated as an admin.
 */
export async function currentRole(env: Env, orgId: string, userId: string): Promise<"member" | "admin" | null> {
  const row = await env.AUTH_DB.prepare("select role from member where organizationId = ? and userId = ? limit 1")
    .bind(orgId, userId)
    .first<{ role: string }>();
  if (row === null) return null;
  if (row.role === "admin" || row.role === "owner") return "admin";
  if (row.role === "member") return "member";
  return null;
}