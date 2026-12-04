import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { confirmDestructive } from "./confirm";
import { featureRefusal, isLargeAction, meter, planAllows } from "./billing";
import { reportUnits } from "./billing-logic";
import { forTenant } from "./db";
import { rateLimited } from "./rate-limit";
import { span } from "./trace";
import { CONFIRM_ABOVE_YEARS, type ReportParams } from "./report-workflow";
import { answerConfirmation, cancelTask } from "./tasks";
import { newEnvelope, type Tenant } from "./tenant";
import { TASK_STATUS_URI, widgetMeta } from "./widgets";

/**
 * The sales report as a long-running task.
 *
 * `generate_sales_report` starts the same Workflow as step 13's `start_sales_report`
 * and returns a task handle (the Workflow instance id) at once. A client that speaks
 * the Tasks extension follows it with tasks/get, answers the large-report question
 * with tasks/update and stops it with tasks/cancel (src/tasks.ts). For every other
 * client the same operations are plain tools, so nothing here needs the extension:
 * get_report_status (step 13), confirm_report and cancel_report.
 */

export function registerTaskTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate a sales report (task)",
      description: `Start a sales report as a background task and return its task id at once. It covers one or more calendar years from \`year\`. A report over more than ${CONFIRM_ABOVE_YEARS} year asks the user to confirm first (status input_required), because it reads a lot of orders. Follow it with get_report_status (or tasks/get in clients that support Tasks); answer the question with confirm_report; stop it with cancel_report. Shows a progress screen in clients that support widgets.`,
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).optional().describe("First calendar year. Defaults to the current year."),
        years: z.number().int().min(1).max(5).default(1).describe("How many calendar years to cover, 1 to 5."),
      }),
      outputSchema: z.object({
        taskId: z.string().describe("The task id (also the report id)."),
        status: z.string().describe("working, or input_required for a large report."),
        year: z.number(),
        years: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: widgetMeta(TASK_STATUS_URI),
    },
    async ({ year, years }, ctx) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      if (!(await planAllows(tenant.orgId, "reports"))) return featureRefusal("reports");
      const cost = reportUnits(years);

      // A report that uses a large share of what is left needs a say-so that states the cost.
      const share = await isLargeAction(tenant.orgId, cost);
      if (share.large) {
        const confirmation = await confirmDestructive({
          server,
          ctx,
          tenant,
          tool: "generate_sales_report",
          args: { year, years },
          summary: `This report will use ${cost} units of your monthly allowance (${share.used} of ${share.limit} used so far).`,
          word: "YES",
        });
        if (confirmation) return confirmation;
      }
      const blocked = await meter(tenant, cost);
      if (blocked) return blocked;
      const firstYear = year ?? new Date().getUTCFullYear();
      const reportId = crypto.randomUUID();

      await forTenant(env, tenant, (tx) => [
        tx.query("insert into sales.reports (org_id, report_id, user_id, year, years) values ($1, $2, $3, $4, $5)", [
          tenant.orgId,
          reportId,
          tenant.userId,
          firstYear,
          years,
        ]),
      ]);
      const params: ReportParams = { envelope: newEnvelope(tenant), reportId, year: firstYear, years };
      await span("workflow.create", { org: tenant.orgId, user: tenant.userId }, () => env.SALES_REPORT.create({ id: reportId, params }));

      const status = years > CONFIRM_ABOVE_YEARS ? "input_required" : "working";
      return {
        content: [
          {
            type: "text",
            text:
              `Task ${reportId} started for ${firstYear}${years > 1 ? `-${firstYear + years - 1}` : ""}. ` +
              (status === "input_required"
                ? "This is a large report: it will ask for confirmation shortly (get_report_status shows the question; answer it with confirm_report). "
                : "") +
              "Follow it with get_report_status.",
          },
        ],
        structuredContent: { taskId: reportId, status, year: firstYear, years },
      };
    },
  );

  server.registerTool(
    "confirm_report",
    {
      title: "Confirm or decline a large report",
      description:
        "Answer the question a large sales report task is asking (status input_required): confirm to run it, or decline to cancel it. Only the user who started the task can answer. This is the plain-tool equivalent of tasks/update.",
      inputSchema: z.object({
        reportId: z.string().uuid().describe("The task id from generate_sales_report."),
        confirm: z.boolean().describe("True to run the report, false to cancel it."),
      }),
      outputSchema: z.object({ delivered: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ reportId, confirm }) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      try {
        const delivered = await answerConfirmation(tenant, reportId, confirm);
        return {
          content: [
            {
              type: "text",
              text: delivered
                ? confirm
                  ? "Confirmed. The report is running."
                  : "Declined. The report will be cancelled."
                : "That task is not waiting for an answer.",
            },
          ],
          structuredContent: { delivered },
        };
      } catch {
        // The same answer for a missing task and one that is not yours.
        return { content: [{ type: "text", text: "No such task." }], isError: true };
      }
    },
  );

  server.registerTool(
    "cancel_report",
    {
      title: "Cancel a report task",
      description:
        "Cancel a running sales report: its background run is terminated. Allowed for the user who started it and for company admins. A report that has already finished is left as it is. This is the plain-tool equivalent of tasks/cancel.",
      inputSchema: z.object({
        reportId: z.string().uuid().describe("The task id from generate_sales_report."),
        confirmationToken: z
          .string()
          .max(2000)
          .optional()
          .describe("Only for clients that cannot show a confirmation form: the token from the first call, sent back with the same arguments."),
      }),
      outputSchema: z.object({ cancelled: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ reportId, confirmationToken }, ctx) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;
      const confirmation = await confirmDestructive({
        server,
        ctx,
        tenant,
        tool: "cancel_report",
        args: { reportId, confirmationToken },
        summary: "This stops the report run for good. It cannot be resumed; you would have to start a new report.",
        word: "CANCEL",
      });
      if (confirmation) return confirmation;
      try {
        await cancelTask(tenant, reportId, "The task was cancelled by the user.");
        return { content: [{ type: "text", text: "Cancel requested. A task that had already finished is unchanged." }], structuredContent: { cancelled: true } };
      } catch {
        return { content: [{ type: "text", text: "No such task." }], isError: true };
      }
    },
  );
}
