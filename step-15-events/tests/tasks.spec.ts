import { describe, expect, it } from "vitest";
import {
  CONFIRM_KEY,
  readConfirmation,
  TASKS_EXTENSION_ID,
  toTaskState,
  toTaskStatus,
  type ReportTaskRow,
} from "../src/task-wire";

const row = (patch: Partial<ReportTaskRow>): ReportTaskRow => ({
  report_id: "11111111-1111-4111-8111-111111111111",
  year: 2026,
  years: 1,
  stage: "reading-orders",
  status: "running",
  reason: null,
  input_prompt: null,
  body: null,
  ...patch,
});

describe("task status", () => {
  it("maps every report status to a task status", () => {
    expect(toTaskStatus("running")).toBe("working");
    expect(toTaskStatus("pending_approval")).toBe("working");
    expect(toTaskStatus("input_required")).toBe("input_required");
    expect(toTaskStatus("published")).toBe("completed");
    expect(toTaskStatus("cancelled")).toBe("cancelled");
    for (const failed of ["failed", "refused", "expired"]) expect(toTaskStatus(failed)).toBe("failed");
  });
});

describe("tasks/get state", () => {
  it("uses the report id as the task id and reports progress while working", () => {
    const state = toTaskState(row({}));
    expect(state.taskId).toBe("11111111-1111-4111-8111-111111111111");
    expect(state.status).toBe("working");
    expect(state.statusMessage).toContain("reading-orders");
    expect(state.result).toBeUndefined();
  });

  it("asks the large-report question as an elicitation form while input_required", () => {
    const state = toTaskState(row({ status: "input_required", input_prompt: "Run 3 years?" }));
    expect(state.status).toBe("input_required");
    const request = state.inputRequests?.[CONFIRM_KEY] as { method: string; params: { message: string; mode: string } };
    expect(request.method).toBe("elicitation/create");
    expect(request.params.mode).toBe("form");
    expect(request.params.message).toBe("Run 3 years?");
  });

  it("returns the report as the result only once published", () => {
    const body = { year: 2026, years: 1, orders: 2, revenue: 150, byMonth: [], topProducts: [], topCustomers: [] };
    expect(toTaskState(row({ status: "pending_approval", body })).result).toBeUndefined();
    const done = toTaskState(row({ status: "published", body }));
    expect(done.status).toBe("completed");
    expect(done.result).toMatchObject({ structuredContent: { orders: 2 } });
  });

  it("carries the reason as the error when a task fails", () => {
    const state = toTaskState(row({ status: "refused", reason: "The approver is no longer an admin." }));
    expect(state.status).toBe("failed");
    expect(state.error?.message).toContain("no longer an admin");
  });
});

describe("tasks/update answers", () => {
  it("reads accept + confirm, decline and cancel", () => {
    expect(readConfirmation({ [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } })).toBe(true);
    expect(readConfirmation({ [CONFIRM_KEY]: { action: "accept", content: { confirm: false } } })).toBe(false);
    expect(readConfirmation({ [CONFIRM_KEY]: { action: "decline" } })).toBe(false);
    expect(readConfirmation({ [CONFIRM_KEY]: { action: "cancel" } })).toBe(false);
  });

  it("ignores unknown keys and malformed answers", () => {
    expect(readConfirmation({ other: { action: "accept", content: { confirm: true } } })).toBeNull();
    expect(readConfirmation({ [CONFIRM_KEY]: { action: "accept", content: { confirm: "yes" } } })).toBeNull();
    expect(readConfirmation(null)).toBeNull();
    expect(readConfirmation("accept")).toBeNull();
  });
});

describe("source checks", () => {
  const sources = import.meta.glob("../src/{tasks,task-tools}.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const all = Object.values(sources).join("\n");

  it("declares the extension id", () => {
    expect(TASKS_EXTENSION_ID).toBe("io.modelcontextprotocol/tasks");
  });

  it("looks every task up in the caller's company, and only the starter may answer", () => {
    expect(all).toContain("org_id = $1 and report_id = $2");
    expect(all).toContain("row.user_id !== tenant.userId");
  });

  it("never takes a company or user from an argument", () => {
    expect(all).not.toMatch(/\borgId\s*:\s*z\./);
    expect(all).not.toMatch(/\buserId\s*:\s*z\./);
  });
});