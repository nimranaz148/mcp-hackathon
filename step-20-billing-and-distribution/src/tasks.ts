import { ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { rateLimited } from "./rate-limit";
import type { ConfirmationPayload } from "./report-workflow";
import { readConfirmation, TASKS_EXTENSION_ID, toTaskState, type ReportTaskRow } from "./task-wire";
import type { Tenant } from "./tenant";

/**
 * The Tasks extension's methods: tasks/get, tasks/update and tasks/cancel.
 *
 * A task is a sales report. Its task id IS the Workflow instance id (the report id),
 * and the id alone proves nothing: every method looks it up in the CALLER'S company
 * under row-level security, so an id from another company is "unknown", with the same
 * error as an id that never existed.
 */

const taskParams = z.object({ taskId: z.string().uuid() });
const updateParams = z.object({ taskId: z.string().uuid(), inputResponses: z.record(z.string(), z.unknown()) });
const anyResult = z.record(z.string(), z.unknown());

const unknownTask = () => new ProtocolError(-32602, "Unknown task");

type Row = ReportTaskRow & { user_id: string };

async function loadTask(tenant: Tenant, taskId: string): Promise<Row> {
  const [rows] = await forTenant<[Row[]]>(env, tenant, (tx) => [
    tx.query(
      `select report_id, year, years, stage, status, reason, input_prompt, body, user_id
         from sales.reports where org_id = $1 and report_id = $2`,
      [tenant.orgId, taskId],
    ),
  ]);
  if (!rows[0]) throw unknownTask();
  return rows[0];
}

/** Cancels a task: terminates its Workflow run, then records it. Shared with the cancel tool. */
export async function cancelTask(tenant: Tenant, taskId: string, reason: string): Promise<void> {
  const row = await loadTask(tenant, taskId);
  // Only the person who started it, or an admin, may cancel it.
  if (row.user_id !== tenant.userId && tenant.role !== "admin") {
    throw unknownTask();
  }
  // Cooperative: a finished task stays as it is.
  if (["published", "refused", "expired", "failed", "cancelled"].includes(row.status)) return;

  const instance = await env.SALES_REPORT.get(taskId);
  await instance.terminate();
  await forTenant(env, tenant, (tx) => [
    tx.query(
      "update sales.reports set stage = 'cancelled', status = 'cancelled', reason = $3, updated_at = now() where org_id = $1 and report_id = $2 and status in ('running', 'input_required', 'pending_approval')",
      [tenant.orgId, taskId, reason],
    ),
  ]);
}

/**
 * Delivers the user's answer to a task that is input_required. Only the user who
 * started the task may answer for it; a task that is not waiting ignores the answer.
 * The Workflow re-checks the answer's user and their membership when it arrives.
 */
export async function answerConfirmation(tenant: Tenant, taskId: string, confirmed: boolean): Promise<boolean> {
  const row = await loadTask(tenant, taskId);
  if (row.user_id !== tenant.userId) throw unknownTask();
  if (row.status !== "input_required") return false;

  const instance = await env.SALES_REPORT.get(taskId);
  const payload: ConfirmationPayload = { userId: tenant.userId, confirmed };
  await instance.sendEvent({ type: "report-confirmation", payload });
  return true;
}

export function registerTasks(server: McpServer, tenant: Tenant): void {
  // Say that this server speaks the extension. (Clients only get a task handle from
  // generate_sales_report; tasks/* then work on that id.)
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION_ID]: {} } } as never);

  server.server.setRequestHandler("tasks/get", { params: taskParams, result: anyResult }, async ({ taskId }) => {
    return toTaskState(await loadTask(tenant, taskId)) as unknown as Record<string, unknown>;
  });

  server.server.setRequestHandler("tasks/update", { params: updateParams, result: anyResult }, async ({ taskId, inputResponses }) => {
    const confirmed = readConfirmation(inputResponses);
    // Unknown keys or a malformed answer are acknowledged and ignored.
    if (confirmed !== null) await answerConfirmation(tenant, taskId, confirmed);
    return {};
  });

  server.server.setRequestHandler("tasks/cancel", { params: taskParams, result: anyResult }, async ({ taskId }) => {
    const limited = await rateLimited(tenant);
    if (limited) throw new ProtocolError(-32000, "Rate limit reached. Try again shortly.");
    await cancelTask(tenant, taskId, "The task was cancelled by the user.");
    return {};
  });
}