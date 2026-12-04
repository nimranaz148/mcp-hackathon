/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { ORDER_FORM_URI, ORDERS_TABLE_URI, SALES_CHART_URI, WIDGET_MIME_TYPE } from "../src/widgets";

/**
 * The portability checklist, as tests. A widget must work the same in Claude and
 * ChatGPT, which means: self-contained, standard APIs only, small, and linked from
 * its tool through `_meta.ui.resourceUri`.
 */

const built = import.meta.glob("../src/widget-html/*.html", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const widgetSources = import.meta.glob("../widgets/src/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const serverSources = import.meta.glob("../src/{orders,widgets}.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const BUDGET_BYTES = 800_000;

describe("built widgets (run `npm run build:widgets` first)", () => {
  const entries = Object.entries(built);

  it("has one page per widget", () => {
    expect(entries.map(([path]) => path.split("/").pop()).sort()).toEqual(["order-form.html", "orders-table.html", "plan-status.html", "sales-chart.html", "sales-dashboard.html", "task-status.html"]);
  });

  for (const [path, html] of entries) {
    const name = path.split("/").pop()!;

    it(`${name} is self-contained: no external script, style or image`, () => {
      // The sandbox cannot fetch anything, so a remote URL means a blank widget.
      expect(html).not.toMatch(/<script[^>]+src=["']?(https?:)?\/\//i);
      expect(html).not.toMatch(/<link[^>]+href=["']?(https?:)?\/\//i);
      expect(html).not.toMatch(/<img[^>]+src=["']?https?:/i);
      expect(html).toContain('id="root"');
    });

    it(`${name} stays within the ${BUDGET_BYTES} byte budget`, () => {
      expect(html.length).toBeLessThan(BUDGET_BYTES);
    });
  }
});

describe("portability", () => {
  it("uses the standard MCP mime type and ui:// URIs", () => {
    expect(WIDGET_MIME_TYPE).toBe("text/html;profile=mcp-app");
    for (const uri of [ORDERS_TABLE_URI, SALES_CHART_URI, ORDER_FORM_URI]) expect(uri).toMatch(/^ui:\/\//);
  });

  it("uses no client-specific APIs in the widgets or the server", () => {
    const all = [...Object.values(widgetSources), ...Object.values(serverSources)].join("\n");
    expect(all).not.toMatch(/window\.openai/);
    expect(all).not.toMatch(/openai\/outputTemplate/);
    expect(all).not.toMatch(/window\.open\(/); // blocked by the sandbox; use app.openLink
  });

  it("never renders model or database text as raw HTML", () => {
    expect(Object.values(widgetSources).join("\n")).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
  });

  it("links each data tool to its widget through _meta.ui.resourceUri", () => {
    const orders = Object.entries(serverSources).find(([p]) => p.endsWith("/orders.ts"))![1];
    expect(orders).toContain("widgetMeta(ORDERS_TABLE_URI)");
    expect(orders).toContain("widgetMeta(SALES_CHART_URI)");
    const widgets = Object.entries(serverSources).find(([p]) => p.endsWith("/widgets.ts"))![1];
    expect(widgets).toContain("widgetMeta(ORDER_FORM_URI)");
  });
});
