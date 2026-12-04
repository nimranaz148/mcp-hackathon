import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { featureRefusal, meter, planAllows } from "./billing";
import { reportUnits } from "./billing-logic";
import { forTenant } from "./db";
import { rateLimited } from "./rate-limit";
import { summarize, type Report } from "./report-logic";
import type { ApprovalPayload, ReportParams } from "./report-workflow";
import { isAdmin, newEnvelope, type Tenant } from "./tenant";

/**
 * Tools that drive the generate-sales-report Workflow. The tools only start it,
 * look at it and approve it: the work itself runs in the Workflow, so no tool call
 * stays open while a year of orders is read.
 */

type ReportRow = {
  report_id: string;
  year: number;
  stage: string;
  status: string;
  reason: string | null;
  body: Report | null;
  approved_by: string | null;
  input_prompt: string | null;
};

const statusShape = z.object({
  reportId: z.string(),
  year: z.number(),
  stage: z.string().describe("The step the run is on."),
  status: z.string().describe("running, pending_approval, published, refused, expired or failed."),
  finished: z.boolean(),
  reason: z.string().nullable().describe("Why a run was refused, expired or failed."),
  summary: z.string().nullable().describe("A short summary once the report exists."),
  question: z.string().nullable().describe("When status is input_required: the question to put to the user, answered with confirm_report."),
  report: z.unknown().describe("The full report, once it is published; null before."),
});

const FINISHED = new Set(["published", "refused", "expired", "failed", "cancelled"]);

export function registerReportTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a sales report",
      description:
        "Start generating a full-year sales report in the background and return its run id at once. It reads the year's orders, totals them by month, product and customer, then waits for a company admin to approve it. Follow it with get_report_status; an admin publishes it with approve_report.",
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).optional().describe("The calendar year. Defaults to the current year."),
      }),
      outputSchema: z.object({ reportId: z.string(), year: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ year }) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      if (!(await planAllows(tenant.orgId, "reports"))) return featureRefusal("reports");
      const blocked = await meter(tenant, reportUnits(1));
      if (blocked) return blocked;

      const reportYear = year ?? new Date().getUTCFullYear();
      const reportId = crypto.randomUUID();

      await forTenant(env, tenant, (tx) => [
        tx.query("insert into sales.reports (org_id, report_id, user_id, year) values ($1, $2, $3, $4)", [
          tenant.orgId,
          reportId,
          tenant.userId,
          reportYear,
        ]),
      ]);

      // The tenant envelope is the Workflow's only record of whom it works for.
      const params: ReportParams = { envelope: newEnvelope(tenant), reportId, year: reportYear };
      await env.SALES_REPORT.create({ id: reportId, params });

      return {
        content: [{ type: "text", text: `Report ${reportId} for ${reportYear} started. Call get_report_status with this id to follow it.` }],
        structuredContent: { reportId, year: reportYear },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get report status",
      description:
        "Check a sales report run: the step it is on, any problem, and (once the report exists) a short summary. The full report is included only after an admin has approved and published it. Without a report id it shows the signed-in user's most recent run. Call it again until finished is true or the status is pending_approval.",
      inputSchema: z.object({
        reportId: z.string().uuid().optional().describe("The id returned by start_sales_report."),
      }),
      outputSchema: statusShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ reportId }) => {
      // The company's reports, newest first: any member of the company may look,
      // and row-level security keeps every other company's runs out of reach.
      const [rows] = await forTenant<[ReportRow[]]>(env, tenant, (tx) => [
        tx.query(
          `select report_id, year, stage, status, reason, body, approved_by, input_prompt from sales.reports
            where org_id = $1 and ($2::text is null or report_id = $2)
            order by created_at desc limit 1`,
          [tenant.orgId, reportId ?? null],
        ),
      ]);
      const row = rows[0];
      if (!row) {
        return { content: [{ type: "text", text: "No report found. Start one with start_sales_report." }], isError: true };
      }

      const finished = FINISHED.has(row.status);
      const summary = row.body ? summarize(row.body) : null;
      const result = {
        reportId: row.report_id,
        year: Number(row.year),
        stage: row.stage,
        status: row.status,
        finished,
        reason: row.reason,
        summary,
        question: row.status === "input_required" ? row.input_prompt : null,
        // The body is shown in full only once it has been approved.
        report: row.status === "published" ? row.body : null,
      };

      const text =
        `Report ${result.reportId} (${result.year}): ${result.status}, step ${result.stage}.` +
        (result.reason ? ` ${result.reason}` : "") +
        (summary ? ` ${summary}` : "") +
        (row.status === "pending_approval" ? " An admin can publish it with approve_report." : "") +
        (!finished && row.status !== "pending_approval" ? " Not finished yet; check again shortly." : "");
      return { content: [{ type: "text", text }], structuredContent: result };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve and publish a report",
      description:
        "Approve a finished sales report so it is published. Admin only: a member gets a permission error. The report must be waiting for approval (status pending_approval). Publishing re-checks that the approver is still an admin.",
      inputSchema: z.object({ reportId: z.string().uuid().describe("The report to approve.") }),
      outputSchema: z.object({ reportId: z.string(), approved: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ reportId }) => {
      const limited = await rateLimited(tenant);
      if (limited) return limited;

      if (!isAdmin(tenant)) {
        return {
          content: [
            { type: "text", text: "Forbidden (403): only company admins can approve a report. You are a member of this company; ask an admin to do it." },
          ],
          isError: true,
        };
      }

      const [rows] = await forTenant<[{ status: string }[]]>(env, tenant, (tx) => [
        tx.query("select status from sales.reports where org_id = $1 and report_id = $2", [tenant.orgId, reportId]),
      ]);
      // The same answer whether the report is missing or belongs to another company.
      if (!rows[0]) return { content: [{ type: "text", text: "No such report." }], isError: true };
      if (rows[0].status !== "pending_approval") {
        return {
          content: [{ type: "text", text: `This report is ${rows[0].status}, not waiting for approval, so there is nothing to approve.` }],
          isError: true,
        };
      }

      // The approver's id comes from the verified token, never from the arguments.
      const payload: ApprovalPayload = { approverId: tenant.userId };
      const instance = await env.SALES_REPORT.get(reportId);
      await instance.sendEvent({ type: "report-approval", payload });

      return {
        content: [{ type: "text", text: `Approval sent for report ${reportId}. It is published once the run re-checks your admin role; check get_report_status.` }],
        structuredContent: { reportId, approved: true },
      };
    },
  );
}