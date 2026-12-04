import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { confirmDestructive } from "./confirm";
import { forTenant } from "./db";
import { rateLimited } from "./rate-limit";
import { isAdmin, tenantKey, type Tenant } from "./tenant";

/**
 * Company tools: who am I, what are my company's settings, and who is on the team.
 *
 * No tool here takes a company or user id. The company is the one on the verified
 * token; people are named by email, and only inside that company.
 */

const SETTINGS_TTL_SECONDS = 300;

const SettingsSchema = z.object({
  currency: z.string(),
  fiscalYearStartMonth: z.number(),
  salesThreshold: z.number(),
});
type Settings = z.infer<typeof SettingsSchema>;

const DEFAULT_SETTINGS: Settings = { currency: "USD", fiscalYearStartMonth: 1, salesThreshold: 0 };

/** A 403-style refusal the model can explain to the user. */
function forbidden(action: string) {
  return {
    content: [
      {
        type: "text" as const,
        text: `Forbidden (403): only company admins can ${action}. You are a member of this company; ask an admin to do it.`,
      },
    ],
    isError: true,
  };
}

function failure(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

/** Reads settings from KV when cached, otherwise from Neon (and caches them). */
export async function loadSettings(tenant: Tenant): Promise<{ settings: Settings; cached: boolean }> {
  const key = tenantKey(tenant, "settings");

  const hit = SettingsSchema.safeParse(await env.SETTINGS_KV.get(key, "json"));
  if (hit.success) return { settings: hit.data, cached: true };

  const result = await forTenant<
    { currency: string; fiscal_year_start_month: number; sales_threshold: number }[][]
  >(env, tenant, (tx) => [
    tx.query(
      "select currency, fiscal_year_start_month, sales_threshold::float8 as sales_threshold from sales.company_settings where org_id = $1",
      [tenant.orgId],
    ),
  ]);
  const row = result[0]?.[0];
  const settings: Settings = row
    ? {
        currency: row.currency,
        fiscalYearStartMonth: Number(row.fiscal_year_start_month),
        salesThreshold: Number(row.sales_threshold),
      }
    : DEFAULT_SETTINGS;

  await env.SETTINGS_KV.put(key, JSON.stringify(settings), { expirationTtl: SETTINGS_TTL_SECONDS });
  return { settings, cached: false };
}

export function registerCompanyTools(server: McpServer, tenant: Tenant): void {
  // ---------------------------------------------------------------------
  // list_my_companies
  // ---------------------------------------------------------------------
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List every company the signed-in user belongs to, with their role in each, and which one this connection is working in. A connection speaks for one company for its whole life: to work in another company, the user must disconnect and reconnect this server and choose that company. No tool can switch it.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        companies: z.array(
          z.object({
            name: z.string().describe("The company's name."),
            role: z.string().describe("The user's role there: admin or member."),
            current: z.boolean().describe("True for the company this connection is working in."),
          }),
        ),
        count: z.number(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const { results } = await env.AUTH_DB.prepare(
        'select o.id as id, o.name as name, m.role as role from member m join organization o on o.id = m.organizationId where m.userId = ? order by m.createdAt asc limit 50',
      )
        .bind(tenant.userId)
        .all<{ id: string; name: string; role: string }>();

      const companies = results.map((row) => ({
        name: row.name,
        role: row.role === "member" ? "member" : "admin",
        current: row.id === tenant.orgId,
      }));

      return {
        content: [
          {
            type: "text",
            text:
              `You belong to ${companies.length} company(ies):\n` +
              companies.map((c) => `- ${c.name} · ${c.role}${c.current ? " (this connection)" : ""}`).join("\n") +
              "\nTo work in a different company, disconnect and reconnect this server and choose it.",
          },
        ],
        structuredContent: { companies, count: companies.length },
      };
    },
  );

  // ---------------------------------------------------------------------
  // get_company_settings
  // ---------------------------------------------------------------------
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Read the signed-in user's company settings: reporting currency, the month the fiscal year starts, and the sales threshold used to flag large orders. Any member may read them.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        currency: z.string().describe("Three-letter currency code, for example USD."),
        fiscalYearStartMonth: z.number().describe("1 (January) to 12 (December)."),
        salesThreshold: z.number().describe("Order total above which a sale counts as large."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const { settings } = await loadSettings(tenant);
      return {
        content: [
          {
            type: "text",
            text: `Currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStartMonth}, large-sale threshold ${settings.salesThreshold}.`,
          },
        ],
        structuredContent: settings,
      };
    },
  );

  // ---------------------------------------------------------------------
  // update_company_settings (admin only)
  // ---------------------------------------------------------------------
  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change the company's reporting currency, fiscal year start month or sales threshold. Admin only: a member gets a permission error. Send only the fields to change; the others keep their values.",
      inputSchema: z.object({
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/, "Use a three-letter uppercase currency code, for example USD.")
          .optional()
          .describe("Three-letter currency code, for example USD or PKR."),
        fiscalYearStartMonth: z
          .number()
          .int()
          .min(1)
          .max(12)
          .optional()
          .describe("Month the fiscal year starts, 1 (January) to 12 (December)."),
        salesThreshold: z
          .number()
          .min(0)
          .max(1_000_000_000)
          .optional()
          .describe("Order total above which a sale counts as large. Zero turns it off."),
      }),
      outputSchema: z.object({
        currency: z.string(),
        fiscalYearStartMonth: z.number(),
        salesThreshold: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ currency, fiscalYearStartMonth, salesThreshold }) => {
      // Every tool that changes something counts against the user's per-minute limit first.
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      if (!isAdmin(tenant)) return forbidden("change company settings");
      if (currency === undefined && fiscalYearStartMonth === undefined && salesThreshold === undefined) {
        return failure("Nothing to change. Send at least one of currency, fiscalYearStartMonth or salesThreshold.");
      }

      const result = await forTenant<
        { currency: string; fiscal_year_start_month: number; sales_threshold: number }[][]
      >(env, tenant, (tx) => [
        tx.query(
          `insert into sales.company_settings as s (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
           values ($1, coalesce($2::text, 'USD'), coalesce($3::int, 1), coalesce($4::numeric, 0), $5)
           on conflict (org_id) do update set
             currency = coalesce($2::text, s.currency),
             fiscal_year_start_month = coalesce($3::int, s.fiscal_year_start_month),
             sales_threshold = coalesce($4::numeric, s.sales_threshold),
             updated_at = now(),
             updated_by = $5
           returning currency, fiscal_year_start_month, sales_threshold::float8 as sales_threshold`,
          [tenant.orgId, currency ?? null, fiscalYearStartMonth ?? null, salesThreshold ?? null, tenant.userId],
        ),
      ]);
      const row = result[0][0];

      // Clear the cache only after the write has committed, so the next read
      // repopulates it from the new row.
      await env.SETTINGS_KV.delete(tenantKey(tenant, "settings"));

      const settings: Settings = {
        currency: row.currency,
        fiscalYearStartMonth: Number(row.fiscal_year_start_month),
        salesThreshold: Number(row.sales_threshold),
      };
      return {
        content: [
          {
            type: "text",
            text: `Settings updated: currency ${settings.currency}, fiscal year starts in month ${settings.fiscalYearStartMonth}, threshold ${settings.salesThreshold}.`,
          },
        ],
        structuredContent: settings,
      };
    },
  );

  // ---------------------------------------------------------------------
  // invite_member (admin only)
  // ---------------------------------------------------------------------
  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite a person to the signed-in user's company by email, as a member or an admin. Admin only. The person joins automatically when they sign up with that email. The invitation expires after 7 days.",
      inputSchema: z.object({
        email: z.string().email().max(254).describe("Email address of the person to invite."),
        role: z.enum(["member", "admin"]).default("member").describe("The role they get in this company."),
      }),
      outputSchema: z.object({
        email: z.string(),
        role: z.string(),
        expiresAt: z.string().describe("When the invitation expires, ISO 8601."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, role }) => {
      // Every tool that changes something counts against the user's per-minute limit first.
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      if (!isAdmin(tenant)) return forbidden("invite people");
      const address = email.trim().toLowerCase();

      const existing = await env.AUTH_DB.prepare(
        'select 1 as found from member m join "user" u on u.id = m.userId where m.organizationId = ? and lower(u.email) = ? limit 1',
      )
        .bind(tenant.orgId, address)
        .first();
      if (existing) return failure(`${address} is already a member of this company.`);

      const pending = await env.AUTH_DB.prepare(
        "select 1 as found from invitation where organizationId = ? and lower(email) = ? and status = 'pending' and expiresAt > ? limit 1",
      )
        .bind(tenant.orgId, address, Date.now())
        .first();
      if (pending) return failure(`${address} already has a pending invitation to this company.`);

      const now = Date.now();
      const expiresAt = now + 7 * 24 * 60 * 60 * 1000;
      await env.AUTH_DB.prepare(
        "insert into invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) values (?, ?, ?, ?, 'pending', ?, ?, ?)",
      )
        .bind(crypto.randomUUID(), tenant.orgId, address, role, expiresAt, now, tenant.userId)
        .run();

      const expires = new Date(expiresAt).toISOString();
      return {
        content: [
          {
            type: "text",
            text: `Invited ${address} as ${role}. They join this company automatically when they sign up with that email (valid until ${expires}).`,
          },
        ],
        structuredContent: { email: address, role, expiresAt: expires },
      };
    },
  );

  // ---------------------------------------------------------------------
  // remove_member (admin only)
  // ---------------------------------------------------------------------
  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove a person from the signed-in user's company, by email. Admin only. They lose access on their very next call, even if their sign-in is still valid. You cannot remove yourself or the company's last admin.",
      inputSchema: z.object({
        email: z.string().email().max(254).describe("Email address of the member to remove."),
        confirmationToken: z
          .string()
          .max(2000)
          .optional()
          .describe("Only for clients that cannot show a confirmation form: the token from the first call, sent back with the same arguments."),
      }),
      outputSchema: z.object({ removed: z.string(), remainingMembers: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, confirmationToken }, ctx) => {
      // Every tool that changes something counts against the user's per-minute limit first.
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      if (!isAdmin(tenant)) return forbidden("remove people");
      const address = email.trim().toLowerCase();

      const target = await env.AUTH_DB.prepare(
        'select m.id as memberId, m.userId as userId, m.role as role from member m join "user" u on u.id = m.userId where m.organizationId = ? and lower(u.email) = ? limit 1',
      )
        .bind(tenant.orgId, address)
        .first<{ memberId: string; userId: string; role: string }>();
      if (target === null) return failure(`No member with the email ${address} in this company.`);

      if (target.userId === tenant.userId) {
        return failure("You cannot remove yourself. Ask another admin to do it.");
      }

      if (target.role !== "member") {
        const admins = await env.AUTH_DB.prepare(
          "select count(*) as total from member where organizationId = ? and role != 'member'",
        )
          .bind(tenant.orgId)
          .first<{ total: number }>();
        if ((admins?.total ?? 0) <= 1) return failure("That person is the company's last admin and cannot be removed.");
      }

      // Removing someone is hard to undo, so the user must confirm it first.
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

      await env.AUTH_DB.prepare("delete from member where id = ? and organizationId = ?")
        .bind(target.memberId, tenant.orgId)
        .run();

      const left = await env.AUTH_DB.prepare("select count(*) as total from member where organizationId = ?")
        .bind(tenant.orgId)
        .first<{ total: number }>();
      const remainingMembers = Number(left?.total ?? 0);

      return {
        content: [
          {
            type: "text",
            text: `Removed ${address}. They lose access on their next call. ${remainingMembers} member(s) remain.`,
          },
        ],
        structuredContent: { removed: address, remainingMembers },
      };
    },
  );
}
