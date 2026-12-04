import type { McpServer } from "@modelcontextprotocol/server";
import type { Tenant } from "./tenant";
// Built by `npm run build:widgets`: each file is one self-contained HTML page with its React
// code and CSS inlined, because a widget's sandbox cannot fetch anything.
import inventoryDashboardHtml from "./widget-html/inventory-dashboard.html";
import poCardHtml from "./widget-html/po-card.html";
import reorderFormHtml from "./widget-html/reorder-form.html";
import stockTableHtml from "./widget-html/stock-table.html";

/**
 * MCP Apps widgets: React screens that render inside the chat. Only standard pieces are
 * used (a `ui://` resource with the MCP Apps mime type, and a tool that points at it with
 * `_meta.ui.resourceUri`), so the same server works in Claude and ChatGPT. A host without
 * widget support ignores the link and shows the tool's text.
 */

export const WIDGET_MIME_TYPE = "text/html;profile=mcp-app";

export const STOCK_TABLE_URI = "ui://inventory/stock-table.html";
export const REORDER_FORM_URI = "ui://inventory/reorder-form.html";
export const PO_CARD_URI = "ui://inventory/po-card.html";
export const INVENTORY_DASHBOARD_URI = "ui://inventory/inventory-dashboard.html";

export const widgetMeta = (resourceUri: string) => ({ ui: { resourceUri } });

const WIDGETS = [
  { name: "Stock table", uri: STOCK_TABLE_URI, html: stockTableHtml, description: "Products with stock levels, low stock flagged, paged." },
  { name: "Reorder form", uri: REORDER_FORM_URI, html: reorderFormHtml, description: "Suggested purchase orders per supplier, adjustable, with a create button." },
  { name: "Purchase-order card", uri: PO_CARD_URI, html: poCardHtml, description: "One purchase order with its lines, total and status." },
  { name: "Inventory dashboard", uri: INVENTORY_DASHBOARD_URI, html: inventoryDashboardHtml, description: "KPI cards, a chart and a table composed for the question asked." },
] as const;

export function registerWidgets(server: McpServer, _tenant: Tenant): void {
  // The HTML holds no company data: data arrives through the tool result the host passes in.
  for (const widget of WIDGETS) {
    server.registerResource(widget.name, widget.uri, { description: widget.description, mimeType: WIDGET_MIME_TYPE }, async () => ({
      contents: [{ uri: widget.uri, mimeType: WIDGET_MIME_TYPE, text: widget.html, _meta: { ui: { prefersBorder: false } } }],
    }));
  }
}