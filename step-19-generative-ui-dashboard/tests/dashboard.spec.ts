/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { buildDashboard, FOCUSES, monthOverMonth, PART_TYPES, summarizeDashboard, type DashboardData } from "../src/dashboard-logic";
import { scoreEval, WIDGET_BY_TOOL } from "../evals/score.mjs";
import dashboardPrompts from "../evals/dashboard-prompts.json";

const data: DashboardData = {
  revenue: 1000,
  orders: 4,
  months: [
    { label: "2026-01", revenue: 400 },
    { label: "2026-02", revenue: 600 },
  ],
  products: [
    { label: "Rice", revenue: 700 },
    { label: "Tea", revenue: 300 },
  ],
  customers: [
    { label: "Acme", revenue: 900 },
    { label: "Bravo", revenue: 100 },
  ],
};

describe("intent to screen", () => {
  it("builds a different set of parts for each focus", () => {
    const ids = FOCUSES.map((f) => buildDashboard(f, data).map((p) => p.id).join(","));
    expect(new Set(ids).size).toBe(FOCUSES.length);
  });

  it("only ever uses the approved part types", () => {
    for (const focus of FOCUSES) for (const part of buildDashboard(focus, data)) expect(PART_TYPES).toContain(part.type);
  });

  it("overview shows revenue, orders, average order and the month-over-month change", () => {
    const parts = buildDashboard("overview", data);
    const byId = Object.fromEntries(parts.map((p) => [p.id, p]));
    expect(byId.revenue).toMatchObject({ value: 1000 });
    expect(byId.orders).toMatchObject({ value: 4 });
    expect(byId.avg).toMatchObject({ value: 250 });
    expect(byId.mom).toMatchObject({ value: 50, format: "percent" });
  });

  it("computes month-over-month, and says n/a with fewer than two months", () => {
    expect(monthOverMonth(data.months)).toBe(0.5);
    expect(monthOverMonth(data.months.slice(0, 1))).toBeNull();
    const parts = buildDashboard("overview", { ...data, months: [] });
    expect(parts.find((p) => p.id === "mom")).toMatchObject({ value: "n/a", format: "text" });
  });

  it("shows shares that add up for products and customers", () => {
    const table = buildDashboard("products", data).find((p) => p.type === "table");
    expect(table && table.type === "table" && table.rows.map((r) => r.share)).toEqual([70, 30]);
  });

  it("copes with an empty company", () => {
    const empty: DashboardData = { revenue: 0, orders: 0, months: [], products: [], customers: [] };
    for (const focus of FOCUSES) expect(() => buildDashboard(focus, empty)).not.toThrow();
    expect(summarizeDashboard("overview", buildDashboard("overview", empty))).toContain("Sales dashboard");
  });

  it("keeps free text only in labels the widget escapes: no part carries HTML fields", () => {
    const text = JSON.stringify(buildDashboard("customers", { ...data, customers: [{ label: "<img src=x onerror=alert(1)>", revenue: 1 }] }));
    expect(text).toContain("<img"); // it is data...
    const sources = import.meta.glob("../widgets/src/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.values(sources).join("\n")).not.toMatch(/dangerouslySetInnerHTML|innerHTML/); // ...and never rendered as HTML
  });
});

describe("dashboard evals", () => {
  const prompts = dashboardPrompts.prompts as { id: string; expectTool: string; expectArgs?: Record<string, unknown> }[];

  it("has 20 prompts, most of them for the dashboard", () => {
    expect(prompts).toHaveLength(20);
    expect(prompts.filter((p) => p.expectTool === "show_sales_dashboard").length).toBeGreaterThanOrEqual(14);
  });

  it("maps the dashboard tool to its widget", () => {
    expect(WIDGET_BY_TOOL.show_sales_dashboard).toBe("SalesDashboard");
  });

  it("scores a focus argument", () => {
    const entry = prompts.find((p) => p.id === "d04")!;
    expect(scoreEval(entry, [{ name: "show_sales_dashboard", input: { focus: "trend" } }]).pass).toBe(true);
    expect(scoreEval(entry, [{ name: "show_sales_dashboard", input: { focus: "products" } }]).pass).toBe(false);
  });
});