/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { scoreEval, WIDGET_BY_TOOL } from "../evals/score.mjs";
import promptsFile from "../evals/prompts.json";

type Entry = { id: string; role: string; prompt: string; expectTool: string; expectArgs?: Record<string, unknown> };
const prompts = promptsFile.prompts as Entry[];
const sources = import.meta.glob("../src/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const registered = new Set(Object.values(sources).flatMap((s) => [...s.matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1])));

describe("the eval set", () => {
  it("has 20 prompts with unique ids, from staff and managers", () => {
    expect(prompts).toHaveLength(20);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(20);
    expect(prompts.some((p) => p.role === "staff")).toBe(true);
    expect(prompts.some((p) => p.role === "manager")).toBe(true);
  });

  it("only expects tools the server really registers", () => {
    for (const p of prompts) expect(registered.has(p.expectTool), `${p.id}: ${p.expectTool}`).toBe(true);
  });

  it("covers every screen (stock table, reorder form, purchase-order card, dashboard)", () => {
    const covered = new Set(prompts.map((p) => WIDGET_BY_TOOL[p.expectTool as keyof typeof WIDGET_BY_TOOL]).filter(Boolean));
    for (const widget of ["StockTable", "ReorderForm", "PurchaseOrderCard", "InventoryDashboard"]) expect(covered.has(widget), widget).toBe(true);
  });

  it("scores the first call, including arguments", () => {
    const entry = prompts.find((p) => p.id === "i02")!;
    expect(scoreEval(entry, [{ name: "list_products", input: { lowOnly: true } }]).pass).toBe(true);
    expect(scoreEval(entry, [{ name: "list_products", input: { lowOnly: false } }]).pass).toBe(false);
    expect(scoreEval(entry, []).pass).toBe(false);
  });
});