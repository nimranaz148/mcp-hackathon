/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { argsMatch, resultsTable, scoreEval, WIDGET_BY_TOOL } from "../evals/score.mjs";
import promptsFile from "../evals/prompts.json";
import dashboardFile from "../evals/dashboard-prompts.json";

type Entry = { id: string; role: string; prompt: string; expectTool: string; expectArgs?: Record<string, unknown> };
const prompts = promptsFile.prompts as Entry[];

const sources = import.meta.glob("../src/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
// Every tool the server registers: `registerTool(\n "name",` anywhere in src.
const registered = new Set(Object.values(sources).flatMap((s) => [...s.matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1])));

describe("the eval set", () => {
  it("has 30 prompts with unique ids", () => {
    expect(prompts).toHaveLength(30);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(30);
  });

  it("mixes manager and staff prompts", () => {
    expect(prompts.filter((p) => p.role === "manager").length).toBeGreaterThanOrEqual(10);
    expect(prompts.filter((p) => p.role === "staff").length).toBeGreaterThanOrEqual(8);
  });

  it("only expects tools the server really registers", () => {
    for (const p of prompts) expect(registered.has(p.expectTool), `${p.id} expects unknown tool ${p.expectTool}`).toBe(true);
  });

  it("covers the widget tools, so the expected screen can be checked", () => {
    // The widget tools are covered by the main set and the dashboard set together.
    const covered = new Set([...prompts, ...(dashboardFile.prompts as Entry[])].map((p) => p.expectTool));
    for (const tool of Object.keys(WIDGET_BY_TOOL)) expect(covered.has(tool), `no prompt for ${tool}`).toBe(true);
  });

  it("registers a lot of tools (a sanity check on the scan above)", () => {
    expect(registered.size).toBeGreaterThan(30);
  });
});

describe("scoring", () => {
  const entry = { id: "x", prompt: "p", expectTool: "get_sales_summary", expectArgs: { groupBy: "month" } };

  it("passes when the first call is the expected tool with the expected arguments", () => {
    expect(scoreEval(entry, [{ name: "get_sales_summary", input: { groupBy: "month", extra: 1 } }]).pass).toBe(true);
  });

  it("fails on the wrong tool, wrong arguments, or no call", () => {
    expect(scoreEval(entry, [{ name: "list_orders", input: {} }]).pass).toBe(false);
    expect(scoreEval(entry, [{ name: "get_sales_summary", input: { groupBy: "product" } }]).reason).toContain("do not include");
    expect(scoreEval(entry, []).reason).toContain("no tool");
  });

  it("judges only the FIRST call", () => {
    expect(scoreEval(entry, [{ name: "list_orders", input: {} }, { name: "get_sales_summary", input: { groupBy: "month" } }]).pass).toBe(false);
  });

  it("matches arguments as a subset", () => {
    expect(argsMatch({ a: 1 }, { a: 1, b: 2 })).toBe(true);
    expect(argsMatch({ a: 1 }, { b: 2 })).toBe(false);
    expect(argsMatch(undefined, {})).toBe(true);
  });

  it("writes a results table with pass and FAIL rows", () => {
    const table = resultsTable("Test", [
      { ...entry, pass: true, reason: "" },
      { ...entry, id: "y", pass: false, reason: "called list_orders" },
    ]);
    expect(table).toContain("1/2 passed");
    expect(table).toContain("FAIL");
  });
});