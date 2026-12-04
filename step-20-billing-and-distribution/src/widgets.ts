import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import type { Tenant } from "./tenant";
// Built by `npm run build:widgets`: each file is one self-contained HTML page with
// its React code and CSS inlined, because a widget's sandbox cannot fetch anything.
import orderFormHtml from "./widget-html/order-form.html";
import planStatusHtml from "./widget-html/plan-status.html";
import ordersTableHtml from "./widget-html/orders-table.html";
import salesChartHtml from "./widget-html/sales-chart.html";
import salesDashboardHtml from "./widget-html/sales-dashboard.html";
import taskStatusHtml from "./widget-html/task-status.html";

/**
 * MCP Apps widgets: React screens that render inside the chat.
 *
 * Only the standard pieces are used, so the same server works in Claude and in
 * ChatGPT: a `ui://` resource served with the MCP Apps mime type, and a tool that
 * points at it through `_meta.ui.resourceUri`. A host without widget support
 * ignores the link and shows the tool's text, which is why every tool still
 * returns a useful text summary.
 */

/** The mime type that tells a host to render the resource as an interactive page. */
export const WIDGET_MIME_TYPE = "text/html;profile=mcp-app";

export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status.html";
export const SALES_DASHBOARD_URI = "ui://stockroom/sales-dashboard.html";
export const PLAN_STATUS_URI = "ui://stockroom/plan-status.html";

/** The `_meta` a tool carries to say "show this widget with my result". */
export function widgetMeta(resourceUri: string) {
  return { ui: { resourceUri } };
}

const WIDGETS = [
  { name: "Orders table", uri: ORDERS_TABLE_URI, html: ordersTableHtml, description: "A paged table of orders." },
  { name: "Sales chart", uri: SALES_CHART_URI, html: salesChartHtml, description: "A bar chart of sales by month, product or customer." },
  { name: "Order form", uri: ORDER_FORM_URI, html: orderFormHtml, description: "A form that records a new order." },
  { name: "Sales dashboard", uri: SALES_DASHBOARD_URI, html: salesDashboardHtml, description: "KPI cards, a chart and a table composed for the user's question." },
  { name: "Plan status", uri: PLAN_STATUS_URI, html: planStatusHtml, description: "The company's plan and this month's usage, with an upgrade button." },
  { name: "Task status", uri: TASK_STATUS_URI, html: taskStatusHtml, description: "Progress of a report task, with confirm and cancel." },
] as const;

export function registerWidgets(server: McpServer, tenant: Tenant): void {
  // The HTML itself holds no company data: data arrives later, through the tool
  // result the host passes in, so the same resource is safe to serve to anyone
  // who is signed in.
  for (const widget of WIDGETS) {
    server.registerResource(
      widget.name,
      widget.uri,
      { description: widget.description, mimeType: WIDGET_MIME_TYPE },
      async () => ({
        contents: [
          {
            uri: widget.uri,
            mimeType: WIDGET_MIME_TYPE,
            text: widget.html,
            // No network origins are declared: a widget talks to the server only
            // through the host (`callServerTool`), never directly.
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      }),
    );
  }

  // ---------------------------------------------------------------------
  // show_order_form: the tool that opens the order-entry widget
  // ---------------------------------------------------------------------
  server.registerTool(
    "show_order_form",
    {
      title: "Show the order form",
      description:
        "Open an interactive form for recording a new order. Use it when the user wants to create or enter an order and has not given every detail. The form lets them pick the customer, date and product lines, then submits the order itself. If the user has already given the customer, products and quantities, call create_order directly instead.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        customers: z.array(z.object({ id: z.string(), name: z.string() })),
        products: z.array(z.object({ id: z.string(), name: z.string(), price: z.number() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: widgetMeta(ORDER_FORM_URI),
    },
    async () => {
      // Capped lists keep the payload small; a company with more would need a
      // search box in the widget.
      const result = await forTenant<
        [{ customer_id: string; name: string }[], { product_id: string; name: string; list_price: number }[]]
      >(env, tenant, (tx) => [
        tx.query("select customer_id, name from sales.customers where org_id = $1 order by name limit 100", [tenant.orgId]),
        tx.query(
          "select product_id, name, list_price::float8 as list_price from sales.products where org_id = $1 order by name limit 100",
          [tenant.orgId],
        ),
      ]);

      const customers = result[0].map((c) => ({ id: c.customer_id, name: c.name }));
      const products = result[1].map((p) => ({ id: p.product_id, name: p.name, price: Number(p.list_price) }));
      return {
        content: [
          {
            type: "text",
            text: `Order form opened with ${customers.length} customer(s) and ${products.length} product(s) to choose from.`,
          },
        ],
        structuredContent: { customers, products },
      };
    },
  );
}
