import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { isAdmin, type Tenant } from "./tenant";

/** Read side of the audit log: a company admin sees who called which tool, never the arguments. */
export function registerAuditTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "list_audit_log",
    {
      title: "List the audit log",
      description:
        "Show the most recent tool calls in the signed-in user's company: who called which tool, when, how it ended (ok, error or denied) and how long it took. Arguments and results are never recorded. Managers only.",
      inputSchema: z.object({
        tool: z.string().regex(/^[a-z_]{1,60}$/).optional().describe("Only calls of this tool."),
        outcome: z.enum(["ok", "error", "denied"]).optional().describe("Only calls that ended this way."),
        limit: z.number().int().min(1).max(100).default(30).describe("How many entries, 1 to 100."),
      }),
      outputSchema: z.object({
        entries: z.array(z.object({ at: z.string(), userId: z.string(), tool: z.string(), outcome: z.string(), durationMs: z.number() })),
        count: z.number(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ tool, outcome, limit }) => {
      if (!isAdmin(tenant)) {
        return {
          content: [{ type: "text", text: "Forbidden (403): only company admins can read the audit log. You are a member of this company; ask an admin." }],
          isError: true,
        };
      }
      const [rows] = await forTenant<[{ at: string; user_id: string; tool: string; outcome: string; duration_ms: number }[]]>(env, tenant, (tx) => [
        tx.query(
          `select at::text, user_id, tool, outcome, duration_ms from inventory.audit_log
            where org_id = $1 and ($2::text is null or tool = $2) and ($3::text is null or outcome = $3)
            order by id desc limit $4`,
          [tenant.orgId, tool ?? null, outcome ?? null, limit],
        ),
      ]);
      const entries = rows.map((r) => ({ at: r.at, userId: r.user_id, tool: r.tool, outcome: r.outcome, durationMs: Number(r.duration_ms) }));
      return {
        content: [{ type: "text", text: entries.length === 0 ? "The audit log is empty." : entries.map((e) => `${e.at} ${e.userId} ${e.tool} ${e.outcome} ${e.durationMs}ms`).join("\n") }],
        structuredContent: { entries, count: entries.length },
      };
    },
  );
}