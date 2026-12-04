import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { buildDashboard, FOCUSES, summarizeDashboard, type DashboardData, type Totals } from "./dashboard-logic";
import { forTenant } from "./db";
import type { Tenant } from "./tenant";
import { SALES_DASHBOARD_URI, widgetMeta } from "./widgets";

/**
 * The intent-driven dashboard. The user asks in plain language; the model picks a
 * `focus`; the server reads live data for the signed-in company (row-level security)
 * and composes a list of approved parts; the widget draws them.
 */

type Row = { label: string; revenue: number };

export function registerDashboardTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "show_sales_dashboard",
    {
      title: "Show the sales dashboard",
      description:
        "Show a sales dashboard for the signed-in user's company, built for the question asked. Pick the focus that matches it: 'overview' for how the business is doing in general (revenue, orders, average order, trend, top products); 'trend' for how sales changed over time or which month was best; 'products' for what sells best; 'customers' for who buys the most. Optionally limit it to one calendar year. Prefer this over list_orders or get_sales_summary when the user wants a picture of the business rather than rows or one number.",
      inputSchema: z.object({
        focus: z.enum(FOCUSES).default("overview").describe("Which view to build: overview, trend, products or customers."),
        year: z.number().int().min(2000).max(2100).optional().describe("Only this calendar year. Omit for all time."),
      }),
      outputSchema: z.object({
        focus: z.string(),
        year: z.number().nullable(),
        parts: z.array(z.record(z.string(), z.unknown())).describe("The approved parts the screen shows: kpi, chart and table."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: widgetMeta(SALES_DASHBOARD_URI),
    },
    async ({ focus, year }) => {
      const yearFilter = "and ($2::int is null or extract(year from o.ordered_on)::int = $2::int)";
      const [totals, months, products, customers] = await forTenant<[{ revenue: number; orders: number }[], Row[], Row[], Row[]]>(
        env,
        tenant,
        (tx) => [
          tx.query(
            `select coalesce(sum(i.quantity * i.unit_price), 0)::float8 as revenue, count(distinct o.order_id)::int as orders
               from sales.orders o left join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
              where o.org_id = $1 ${yearFilter}`,
            [tenant.orgId, year ?? null],
          ),
          tx.query(
            `select to_char(o.ordered_on, 'YYYY-MM') as label, sum(i.quantity * i.unit_price)::float8 as revenue
               from sales.orders o join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
              where o.org_id = $1 ${yearFilter} group by 1 order by 1`,
            [tenant.orgId, year ?? null],
          ),
          tx.query(
            `select p.name as label, sum(i.quantity * i.unit_price)::float8 as revenue
               from sales.orders o join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
               join sales.products p on p.org_id = i.org_id and p.product_id = i.product_id
              where o.org_id = $1 ${yearFilter} group by p.name order by revenue desc limit 50`,
            [tenant.orgId, year ?? null],
          ),
          tx.query(
            `select c.name as label, sum(i.quantity * i.unit_price)::float8 as revenue
               from sales.orders o join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
               join sales.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
              where o.org_id = $1 ${yearFilter} group by c.name order by revenue desc limit 50`,
            [tenant.orgId, year ?? null],
          ),
        ],
      );

      const toTotals = (rows: Row[]): Totals => rows.map((r) => ({ label: r.label, revenue: Number(r.revenue) }));
      const data: DashboardData = {
        revenue: Number(totals[0]?.revenue ?? 0),
        orders: Number(totals[0]?.orders ?? 0),
        months: toTotals(months),
        products: toTotals(products),
        customers: toTotals(customers),
      };

      const parts = buildDashboard(focus, data);
      return {
        content: [{ type: "text", text: summarizeDashboard(focus, parts) }],
        structuredContent: { focus, year: year ?? null, parts: parts as unknown as Record<string, unknown>[] },
      };
    },
  );
}