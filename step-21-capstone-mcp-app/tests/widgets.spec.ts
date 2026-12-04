/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { INVENTORY_DASHBOARD_URI, PO_CARD_URI, REORDER_FORM_URI, STOCK_TABLE_URI, WIDGET_MIME_TYPE } from "../src/widgets";

const built = import.meta.glob("../src/widget-html/*.html", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const widgetSources = import.meta.glob("../widgets/src/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const toolSources = import.meta.glob("../src/{inventory-tools,purchase-tools}.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("built widgets (run `npm run build:widgets` first)", () => {
  it("has the four screens", () => {
    expect(Object.keys(built).map((p) => p.split("/").pop()).sort()).toEqual(["inventory-dashboard.html", "po-card.html", "reorder-form.html", "stock-table.html"]);
  });

  for (const [path, html] of Object.entries(built)) {
    it(`${path.split("/").pop()} is self-contained, themed and under budget`, () => {
      expect(html).not.toMatch(/<script[^>]+src=["']?(https?:)?\/\//i);
      expect(html).not.toMatch(/<link[^>]+href=["']?(https?:)?\/\//i);
      expect(html).toContain('id="root"');
      expect(html).toContain('name="color-scheme"');
      expect(html.length).toBeLessThan(800_000);
    });
  }
});

describe("portability and safety", () => {
  it("uses the standard mime type, ui:// URIs and no client-specific APIs", () => {
    expect(WIDGET_MIME_TYPE).toBe("text/html;profile=mcp-app");
    for (const uri of [STOCK_TABLE_URI, REORDER_FORM_URI, PO_CARD_URI, INVENTORY_DASHBOARD_URI]) expect(uri).toMatch(/^ui:\/\//);
    const all = [...Object.values(widgetSources), ...Object.values(toolSources)].join("\n");
    expect(all).not.toMatch(/window\.openai|openai\/outputTemplate|window\.open\(/);
  });

  it("never renders stored text as HTML, and never asks for card details", () => {
    const all = Object.values(widgetSources).join("\n");
    expect(all).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
    expect(all).not.toMatch(/card.?number|cvc|type="password"/i);
  });

  it("links each screen's tool to its widget", () => {
    const all = Object.values(toolSources).join("\n");
    for (const uri of ["STOCK_TABLE_URI", "REORDER_FORM_URI", "PO_CARD_URI", "INVENTORY_DASHBOARD_URI"]) expect(all).toContain(`widgetMeta(${uri})`);
  });
});