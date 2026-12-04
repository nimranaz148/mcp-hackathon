import { inputRequired, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { companyState, createCheckoutSession } from "./billing";
import { PLANS } from "./billing-logic";
import { buildConfirmationCodec } from "./confirm";
import { env } from "cloudflare:workers";
import { hashArguments } from "./security-policy";
import { isAdmin, type Tenant } from "./tenant";
import { PLAN_STATUS_URI, widgetMeta } from "./widgets";

const planShape = z.object({
  plan: z.string().describe("free, pro or business."),
  planName: z.string(),
  used: z.number().describe("Units used this month."),
  limit: z.number().describe("Units included per month."),
  month: z.string(),
  imports: z.boolean().describe("Whether bulk imports are included."),
  reports: z.boolean().describe("Whether sales reports are included."),
});

export function registerBillingTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "get_my_plan",
    {
      title: "Show my plan and usage",
      description:
        "Show the signed-in user's company plan (free, pro or business), what it includes, and how much of this month's allowance is used. Any member may ask. Use it when someone asks about limits, usage or upgrading. It never takes payment: upgrading is done with upgrade_plan, which opens Stripe's own page.",
      inputSchema: z.object({}),
      outputSchema: planShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: widgetMeta(PLAN_STATUS_URI),
    },
    async () => {
      const usage = await companyState(tenant.orgId).getUsage();
      const plan = PLANS[usage.plan];
      const result = { plan: plan.id, planName: plan.name, used: usage.used, limit: usage.limit, month: usage.month, imports: plan.imports, reports: plan.reports };
      return {
        content: [
          {
            type: "text",
            text: `${plan.name} plan: ${usage.used} of ${usage.limit} units used in ${usage.month}. Bulk imports ${plan.imports ? "included" : "not included"}, reports ${plan.reports ? "included" : "not included"}.`,
          },
        ],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the company's plan",
      description:
        "Start an upgrade of the company's plan to pro or business. Admin only. It opens Stripe's own Checkout page (payment is never taken in the chat, and never asks for card details here). The plan changes only when Stripe confirms the payment, which can take a few moments: check get_my_plan afterwards.",
      inputSchema: z.object({ plan: z.enum(["pro", "business"]).describe("The plan to upgrade to.") }),
      outputSchema: z.object({ plan: z.string(), checkoutUrl: z.string().describe("Stripe Checkout page. Open it in a browser."), note: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan }, ctx) => {
      if (!isAdmin(tenant)) {
        return {
          content: [{ type: "text", text: "Forbidden (403): only company admins can change the company's plan. You are a member of this company; ask an admin." }],
          isError: true,
        };
      }

      const codec = buildConfirmationCodec(env.REQUEST_STATE_SECRET, tenant);
      const argsHash = await hashArguments({ plan });

      // Round 2: the user came back from the Checkout page. Nothing is decided here: the
      // plan changes only when Stripe's signed webhook arrives.
      if (ctx.mcpReq.requestState<{ tool: string; argsHash: string }>()?.tool === "upgrade_plan") {
        const usage = await companyState(tenant.orgId).getUsage();
        return {
          content: [
            {
              type: "text",
              text: `The plan is still ${PLANS[usage.plan].name}. It changes when Stripe confirms the payment (usually within seconds). If you paid, ask again with get_my_plan in a moment.`,
            },
          ],
          structuredContent: { plan: usage.plan, checkoutUrl: "", note: "Waiting for Stripe's confirmation." },
        };
      }

      const session = await createCheckoutSession(tenant, plan);
      const note = "Open this link to pay on Stripe's page. The plan changes when Stripe confirms.";

      // URL-mode elicitation where the client supports it: the client opens the page for the user.
      if (server.server.getClientCapabilities()?.elicitation?.url) {
        return inputRequired({
          inputRequests: {
            checkout: inputRequired.elicitUrl({ message: `Upgrade to ${PLANS[plan].name}: continue to Stripe to pay.`, url: session.url }),
          },
          requestState: await codec.mint({ tool: "upgrade_plan", argsHash }, ctx),
        });
      }

      // Fallback: a plain link.
      return {
        content: [{ type: "text", text: `Upgrade to ${PLANS[plan].name}: open ${session.url} to pay on Stripe's page. ${note}` }],
        structuredContent: { plan, checkoutUrl: session.url, note },
      };
    },
  );
}