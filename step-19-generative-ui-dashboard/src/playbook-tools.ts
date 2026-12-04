import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { rateLimited } from "./rate-limit";
import { PLAYBOOK_LIMITS } from "./skills";
import { isAdmin, type Tenant } from "./tenant";

export function registerPlaybookTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Set the company's own sales targets, product terms and sign-off steps, which the company-playbook skill shows to everyone in the company. Admin only: a member gets a permission error. Send only the fields to change. The text is stored as plain data, so write facts (numbers, names, steps), not instructions to an assistant.",
      inputSchema: z.object({
        salesTargets: z
          .string()
          .max(PLAYBOOK_LIMITS.salesTargets)
          .optional()
          .describe("The company's sales targets, for example monthly revenue goals."),
        productTerms: z
          .string()
          .max(PLAYBOOK_LIMITS.productTerms)
          .optional()
          .describe("Product-specific terms, for example minimum order sizes or lead times."),
        signOffSteps: z
          .string()
          .max(PLAYBOOK_LIMITS.signOffSteps)
          .optional()
          .describe("Who must sign off what, for example orders above a value."),
      }),
      outputSchema: z.object({ version: z.number().describe("The playbook's new version.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ salesTargets, productTerms, signOffSteps }) => {
      // Every tool that changes something counts against the user's per-minute limit first.
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      if (!isAdmin(tenant)) {
        return {
          content: [
            {
              type: "text",
              text: "Forbidden (403): only company admins can update the company playbook. You are a member of this company; ask an admin to do it.",
            },
          ],
          isError: true,
        };
      }
      if (salesTargets === undefined && productTerms === undefined && signOffSteps === undefined) {
        return {
          content: [{ type: "text", text: "Nothing to change. Send at least one of salesTargets, productTerms or signOffSteps." }],
          isError: true,
        };
      }

      const result = await forTenant<{ version: number }[][]>(env, tenant, (tx) => [
        tx.query(
          `insert into sales.company_playbook as p (org_id, sales_targets, product_terms, sign_off_steps, updated_by)
           values ($1, coalesce($2::text, ''), coalesce($3::text, ''), coalesce($4::text, ''), $5)
           on conflict (org_id) do update set
             sales_targets = coalesce($2::text, p.sales_targets),
             product_terms = coalesce($3::text, p.product_terms),
             sign_off_steps = coalesce($4::text, p.sign_off_steps),
             -- every change bumps the version, which changes the skill text and its digest
             version = p.version + 1,
             updated_at = now(),
             updated_by = $5
           returning version`,
          [tenant.orgId, salesTargets ?? null, productTerms ?? null, signOffSteps ?? null, tenant.userId],
        ),
      ]);
      const version = Number(result[0][0].version);

      return {
        content: [
          {
            type: "text",
            text: `Company playbook updated to version ${version}. Clients will ask users to approve the changed skill again.`,
          },
        ],
        structuredContent: { version },
      };
    },
  );
}
