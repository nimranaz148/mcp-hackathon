import type { Report } from "./report-logic";
import { summarize } from "./report-logic";

/**
 * The Tasks extension's wire shapes, in ONE file.
 *
 * Built from the extension overview (modelcontextprotocol.io/extensions/tasks/overview):
 * statuses working / input_required / completed / failed / cancelled; `ttlMs` and
 * `pollIntervalMs`; `tasks/get` returns the task state with `inputRequests` while
 * input_required, `result` when completed and `error` when failed; `tasks/update`
 * carries `inputResponses`; `tasks/cancel` is cooperative. The overview does not show
 * every field name, and the extension is still in beta, so check this file against the
 * full spec (github.com/modelcontextprotocol/ext-tasks) before relying on it. Nothing
 * else in the project knows the wire format: a change belongs here only.
 */

export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";
export const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const TASK_POLL_INTERVAL_MS = 3000;
/** The key of the one question a task asks: "this report is large, run it?" */
export const CONFIRM_KEY = "confirm-large-report";

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

/** A row of sales.reports, as far as a task needs it. */
export type ReportTaskRow = {
  report_id: string;
  year: number;
  years: number;
  stage: string;
  status: string;
  reason: string | null;
  input_prompt: string | null;
  body: Report | null;
};

export type TaskState = {
  taskId: string;
  status: TaskStatus;
  ttlMs: number;
  pollIntervalMs: number;
  statusMessage?: string;
  inputRequests?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
};

/** How a report's status reads as a task status. */
export function toTaskStatus(status: string): TaskStatus {
  switch (status) {
    case "input_required":
      return "input_required";
    case "published":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "refused":
    case "expired":
    case "failed":
      return "failed";
    default:
      // running, and pending_approval: the run is still working towards a result.
      return "working";
  }
}

/** The form-mode elicitation that asks the user to confirm a large report. */
export function confirmationRequest(prompt: string) {
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: prompt,
      requestedSchema: {
        type: "object",
        properties: { confirm: { type: "boolean", title: "Run this report" } },
        required: ["confirm"],
      },
    },
  };
}

/** Builds the task state `tasks/get` returns for a report row. */
export function toTaskState(row: ReportTaskRow): TaskState {
  const status = toTaskStatus(row.status);
  const state: TaskState = {
    taskId: row.report_id,
    status,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_INTERVAL_MS,
  };

  if (row.status === "pending_approval") {
    state.statusMessage = "The report is ready and waiting for a company admin to approve it (approve_report).";
  } else if (status === "working") {
    state.statusMessage = `Step: ${row.stage}.`;
  } else if (status === "input_required" && row.input_prompt) {
    state.inputRequests = { [CONFIRM_KEY]: confirmationRequest(row.input_prompt) };
    state.statusMessage = row.input_prompt;
  } else if (status === "completed" && row.body) {
    state.result = { content: [{ type: "text", text: summarize(row.body) }], structuredContent: row.body };
  } else if (status === "failed") {
    state.error = { code: -32603, message: row.reason ?? "The report could not be completed." };
  } else if (status === "cancelled") {
    state.statusMessage = row.reason ?? "The task was cancelled.";
  }
  return state;
}

/**
 * Reads the user's answer to the confirmation question out of `inputResponses`.
 * Returns null when it is missing or malformed, so the caller can ignore it
 * ("ignore responses for unknown or already-satisfied keys").
 */
export function readConfirmation(inputResponses: unknown): boolean | null {
  if (typeof inputResponses !== "object" || inputResponses === null) return null;
  const response = (inputResponses as Record<string, unknown>)[CONFIRM_KEY] as
    | { action?: unknown; content?: { confirm?: unknown } }
    | undefined;
  if (!response || typeof response !== "object") return null;
  if (response.action === "decline" || response.action === "cancel") return false;
  if (response.action === "accept" && typeof response.content?.confirm === "boolean") return response.content.confirm;
  return null;
}