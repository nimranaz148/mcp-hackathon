import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { currentRole } from "./authority";
import { planAllows } from "./billing";
import { forTenant } from "./db";
import { aggregatePage, mergePages, PAGE_SIZE, type PageAggregate, type PageLine, type Report } from "./report-logic";
import { lookupRoute } from "./router";
import type { TenantEnvelope } from "./tenant";

export type ReportParams = { envelope: TenantEnvelope; reportId: string; year: number; years?: number };
/** The answer to the "this report is large, continue?" question (sent by tasks/update). */
export type ConfirmationPayload = { userId: string; confirmed: boolean };
/** More than this many years of orders asks the user to confirm first. */
export const CONFIRM_ABOVE_YEARS = 1;
export type ApprovalPayload = { approverId: string };

/** Retries for steps that touch the network: three more tries, with growing waits. */
const RETRY = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" } as const;

/**
 * generate_sales_report: a year of sales, read in pages, summed, saved, then held
 * for an admin's approval before it is published.
 *
 * A Workflow runs as saved steps. If the Worker is redeployed or crashes between
 * steps, the run resumes from the last finished step instead of starting over, and
 * a step's returned value is stored, so it is not recomputed. Because a failed step
 * is retried, every step must be safe to run twice: page reads only read, the save
 * is `on conflict do nothing`, and the status updates set absolute values.
 *
 * While the run waits for approval (up to 7 days) it is not running anything: the
 * instance is paused and costs nothing, and it resumes the moment the event
 * arrives or the timeout passes.
 */
export class GenerateSalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    try {
      return await this.execute(event, step);
    } catch (error) {
      // A step failed even after its retries. Say so on the report instead of leaving
      // it looking "running" forever, then let the run fail so it shows in the dashboard.
      const { envelope, reportId } = event.payload;
      await step.do("mark-failed", async () => {
        const route = await lookupRoute(this.env, envelope.orgId);
        await forTenant(this.env, { orgId: envelope.orgId, dbBinding: route.dbBinding }, (tx) => [
          tx.query(
            "update sales.reports set stage = 'failed', status = 'failed', reason = 'A step failed after several tries. Start the report again.', updated_at = now() where org_id = $1 and report_id = $2 and status in ('running', 'pending_approval')",
            [envelope.orgId, reportId],
          ),
        ]);
      });
      throw error;
    }
  }

  private async execute(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const { envelope, reportId, year } = event.payload;
    const years = event.payload.years ?? 1;
    const env = this.env;

    // Every database call goes through the tenant router, so row-level security
    // applies, and the company comes from the envelope the tool built from the token.
    const tenant = async () => ({ orgId: envelope.orgId, dbBinding: (await lookupRoute(env, envelope.orgId)).dbBinding });
    const mark = async (stage: string, status: string, reason: string | null = null) => {
      await forTenant(env, await tenant(), (tx) => [
        tx.query(
          "update sales.reports set stage = $3, status = $4, reason = $5, updated_at = now() where org_id = $1 and report_id = $2",
          [envelope.orgId, reportId, stage, status, reason],
        ),
      ]);
    };

    // 1. The starter must still be a member right now.
    const allowed = await step.do("check-starter", RETRY, async () => {
      const role = await currentRole(env, envelope.orgId, envelope.userId);
      if (role === null) {
        await mark("refused", "refused", "The user who started this report is no longer a member of the company.");
        return false;
      }
      if (!(await planAllows(envelope.orgId, "reports"))) {
        await mark("refused", "refused", "The company's plan no longer includes sales reports.");
        return false;
      }
      await mark("reading-orders", "running");
      return true;
    });
    if (!allowed) return { status: "refused" };

    // 1b. A report over more than a year is large: ask the user to confirm first.
    //     The run pauses here (input_required) until tasks/update sends the answer.
    if (years > CONFIRM_ABOVE_YEARS) {
      const estimate = await step.do("estimate-size", RETRY, async () => {
        const [rows] = await forTenant<[{ n: number }[]]>(env, await tenant(), (tx) => [
          tx.query(
            "select count(*)::int as n from sales.orders where org_id = $1 and ordered_on >= make_date($2::int, 1, 1) and ordered_on < make_date($2::int + $3::int, 1, 1)",
            [envelope.orgId, year, years],
          ),
        ]);
        const prompt = `This report covers ${years} years (${year} to ${year + years - 1}) and about ${rows[0].n} orders. It reads them all and may take a while. Run it?`;
        await forTenant(env, await tenant(), (tx) => [
          tx.query(
            "update sales.reports set stage = 'waiting-for-confirmation', status = 'input_required', input_prompt = $3, updated_at = now() where org_id = $1 and report_id = $2",
            [envelope.orgId, reportId, prompt],
          ),
        ]);
        return rows[0].n;
      });
      void estimate;

      let answer: ConfirmationPayload;
      try {
        answer = (await step.waitForEvent<ConfirmationPayload>("wait-for-confirmation", { type: "report-confirmation", timeout: "1 day" })).payload;
      } catch {
        await step.do("confirmation-expired", async () => mark("cancelled", "cancelled", "Nobody confirmed the large report within a day."));
        return { status: "cancelled" };
      }

      // The answer must come from the person who started the task, who must still be
      // a member right now: a task whose user was removed while it waited is cancelled.
      const go = await step.do("check-confirmation", RETRY, async () => {
        if (answer.userId !== envelope.userId) {
          await mark("cancelled", "cancelled", "The confirmation did not come from the user who started the report.");
          return false;
        }
        if ((await currentRole(env, envelope.orgId, envelope.userId)) === null) {
          await mark("cancelled", "cancelled", "The user who started this report is no longer a member of the company.");
          return false;
        }
        if (!answer.confirmed) {
          await mark("cancelled", "cancelled", "The user chose not to run the large report.");
          return false;
        }
        await mark("reading-orders", "running");
        return true;
      });
      if (!go) return { status: "cancelled" };
    }

    // 2. Read the year in pages. Each page is its own step, so a failure retries
    //    one page, not the whole year, and each returns only a small aggregate.
    const pages: PageAggregate[] = [];
    let cursor = "";
    for (let n = 1; ; n++) {
      const after = cursor;
      const page = await step.do(`read-page-${n}`, RETRY, async (): Promise<PageAggregate> => {
        const [rows] = await forTenant<[PageLine[]]>(env, await tenant(), (tx) => [
          tx.query(
            `with page as (
               select order_id, ordered_on, customer_id from sales.orders
                where org_id = $1 and ordered_on >= make_date($2::int, 1, 1) and ordered_on < make_date($2::int + $4::int, 1, 1) and order_id > $3
                order by order_id limit ${PAGE_SIZE})
             select p.order_id, to_char(p.ordered_on, 'YYYY-MM') as month, c.name as customer, pr.name as product,
                    (i.quantity * i.unit_price)::float8 as revenue
               from page p
               join sales.customers c on c.org_id = $1 and c.customer_id = p.customer_id
               left join sales.order_items i on i.org_id = $1 and i.order_id = p.order_id
               left join sales.products pr on pr.org_id = $1 and pr.product_id = i.product_id
              order by p.order_id`,
            [envelope.orgId, year, after, years],
          ),
        ]);
        return aggregatePage(rows, PAGE_SIZE);
      });
      pages.push(page);
      if (!page.full || page.nextCursor === null) break;
      cursor = page.nextCursor;
    }

    // 3. Add the pages up. Pure, so retrying it gives the same report.
    const report: Report = await step.do("compute-totals", async () => {
      await mark("computing", "running");
      return mergePages(year, pages, years);
    });

    // 4. Save it, waiting for approval. `on conflict do nothing` / absolute updates
    //    make a retry harmless.
    await step.do("save-report", RETRY, async () => {
      await forTenant(env, await tenant(), (tx) => [
        tx.query("update sales.reports set body = $3::jsonb where org_id = $1 and report_id = $2", [
          envelope.orgId,
          reportId,
          JSON.stringify(report),
        ]),
      ]);
      await mark("waiting-for-approval", "pending_approval");
    });

    // 5. Wait for an admin. The instance sleeps here; it is not running or billed.
    let approverId: string;
    try {
      const approval = await step.waitForEvent<ApprovalPayload>("wait-for-approval", { type: "report-approval", timeout: "7 days" });
      approverId = approval.payload.approverId;
    } catch {
      await step.do("expire", async () => mark("expired", "expired", "No admin approved the report within 7 days."));
      return { status: "expired" };
    }

    // 6. Publish, after re-checking authority NOW: the approver must still be an
    //    admin and the starter still a member. Either may have changed while it waited.
    const outcome = await step.do("publish", RETRY, async () => {
      if (!(await planAllows(envelope.orgId, "reports"))) {
        await mark("refused", "refused", "The company's plan no longer includes sales reports.");
        return "refused" as const;
      }
      const approverRole = await currentRole(env, envelope.orgId, approverId);
      if (approverRole !== "admin") {
        await mark("refused", "refused", "The approver is no longer an admin of the company.");
        return "refused" as const;
      }
      if ((await currentRole(env, envelope.orgId, envelope.userId)) === null) {
        await mark("refused", "refused", "The user who started this report is no longer a member of the company.");
        return "refused" as const;
      }
      await forTenant(env, await tenant(), (tx) => [
        tx.query(
          "update sales.reports set stage = 'published', status = 'published', reason = null, approved_by = $3, updated_at = now() where org_id = $1 and report_id = $2",
          [envelope.orgId, reportId, approverId],
        ),
      ]);
      return "published" as const;
    });
    return { status: outcome };
  }
}