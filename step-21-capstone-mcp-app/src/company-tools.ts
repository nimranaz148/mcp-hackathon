import { type McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { confirmDestructive } from "./confirm";
import { rateLimited } from "./rate-limit";
import { isAdmin, type Tenant } from "./tenant";

/**
 * Companies and people. A company is a tenant; staff and managers belong to it. No tool
 * takes a company or user id: the company is the one on the verified token, and people
 * are named by email, only inside that company.
 */

const forbidden = (action: string) => ({
  content: [{ type: "text" as const, text: `Forbidden (403): only managers can ${action}. You are staff in this company; ask a manager.` }],
  isError: true,
});
const failure = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

export function registerCompanyTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List every company the signed-in user belongs to, with their role in each (staff or manager), and which one this connection is working in. A connection speaks for one company for its whole life: to work in another, disconnect and reconnect and choose it. No tool can switch it.",
      inputSchema: z.object({}),
      outputSchema: z.object({ companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const { results } = await env.AUTH_DB.prepare(
        'select o.id as id, o.name as name, m.role as role from member m join organization o on o.id = m.organizationId where m.userId = ? order by m.createdAt asc limit 50',
      )
        .bind(tenant.userId)
        .all<{ id: string; name: string; role: string }>();
      const companies = results.map((r) => ({ name: r.name, role: r.role === "member" ? "staff" : "manager", current: r.id === tenant.orgId }));
      return {
        content: [{ type: "text", text: companies.map((c) => `- ${c.name} · ${c.role}${c.current ? " (this connection)" : ""}`).join("\n") + "\nTo work in a different company, disconnect and reconnect and choose it." }],
        structuredContent: { companies },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description: "List the people in the signed-in user's company with their role (staff or manager). Managers only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      if (!isAdmin(tenant)) return forbidden("list the team");
      const { results } = await env.AUTH_DB.prepare(
        'select u.name as name, u.email as email, m.role as role from member m join "user" u on u.id = m.userId where m.organizationId = ? order by m.createdAt asc limit 100',
      )
        .bind(tenant.orgId)
        .all<{ name: string; email: string; role: string }>();
      const members = results.map((r) => ({ name: r.name, email: r.email, role: r.role === "member" ? "staff" : "manager" }));
      return { content: [{ type: "text", text: members.map((m) => `- ${m.name} <${m.email}> · ${m.role}`).join("\n") }], structuredContent: { members } };
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a person",
      description: "Invite a person to the company by email, as staff or as a manager. Managers only. They join automatically when they sign up with that email. The invitation lasts 7 days.",
      inputSchema: z.object({ email: z.string().email().max(254).describe("Email of the person."), role: z.enum(["member", "admin"]).default("member").describe("member = staff, admin = manager.") }),
      outputSchema: z.object({ email: z.string(), role: z.string(), expiresAt: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, role }) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      if (!isAdmin(tenant)) return forbidden("invite people");
      const address = email.trim().toLowerCase();
      const existing = await env.AUTH_DB.prepare('select 1 as found from member m join "user" u on u.id = m.userId where m.organizationId = ? and lower(u.email) = ? limit 1').bind(tenant.orgId, address).first();
      if (existing) return failure(`${address} is already in this company.`);
      const now = Date.now();
      const expiresAt = now + 7 * 24 * 60 * 60 * 1000;
      await env.AUTH_DB.prepare("insert into invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) values (?, ?, ?, ?, 'pending', ?, ?, ?)")
        .bind(crypto.randomUUID(), tenant.orgId, address, role, expiresAt, now, tenant.userId)
        .run();
      const expires = new Date(expiresAt).toISOString();
      return { content: [{ type: "text", text: `Invited ${address} as ${role === "member" ? "staff" : "manager"} (valid until ${expires}).` }], structuredContent: { email: address, role, expiresAt: expires } };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a person",
      description: "Remove a person from the company, by email. Managers only. They lose access on their very next call. You cannot remove yourself or the last manager. The user is asked to type the person's email to confirm.",
      inputSchema: z.object({
        email: z.string().email().max(254).describe("Email of the person to remove."),
        confirmationToken: z.string().max(2000).optional().describe("Only for clients that cannot show a confirmation form: the token from the first call, sent back with the same arguments."),
      }),
      outputSchema: z.object({ removed: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, confirmationToken }, ctx) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      if (!isAdmin(tenant)) return forbidden("remove people");
      const address = email.trim().toLowerCase();
      const target = await env.AUTH_DB.prepare('select m.id as memberId, m.userId as userId, m.role as role from member m join "user" u on u.id = m.userId where m.organizationId = ? and lower(u.email) = ? limit 1')
        .bind(tenant.orgId, address)
        .first<{ memberId: string; userId: string; role: string }>();
      if (target === null) return failure(`No one with the email ${address} in this company.`);
      if (target.userId === tenant.userId) return failure("You cannot remove yourself. Ask another manager.");
      if (target.role !== "member") {
        const managers = await env.AUTH_DB.prepare("select count(*) as total from member where organizationId = ? and role != 'member'").bind(tenant.orgId).first<{ total: number }>();
        if ((managers?.total ?? 0) <= 1) return failure("That person is the last manager and cannot be removed.");
      }
      const confirmation = await confirmDestructive({
        server,
        ctx,
        tenant,
        tool: "remove_member",
        args: { email: address, confirmationToken },
        summary: `This removes ${address} from the company. They lose access on their very next call.`,
        word: address,
      });
      if (confirmation) return confirmation;
      await env.AUTH_DB.prepare("delete from member where id = ? and organizationId = ?").bind(target.memberId, tenant.orgId).run();
      return { content: [{ type: "text", text: `Removed ${address}.` }], structuredContent: { removed: address } };
    },
  );
}