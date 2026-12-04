import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import type { Tenant } from "./tenant";
import { ORDERS_TABLE_URI, SALES_CHART_URI, widgetMeta } from "./widgets";

type OrderRow = {
  order_id: string;
  ordered_on: string;
  customer_id: string;
  customer_name: string;
  lines: number;
  total: number;
};

export function registerOrderTools(server: McpServer, tenant: Tenant): void {
  // ---------------------------------------------------------------------
  // list_orders: filters + cursor pagination
  // ---------------------------------------------------------------------
  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the signed-in user's company orders, newest-friendly page by page. Filter by date range (ordered_on), customer or product, and page with a cursor. Use this when the user wants to browse orders instead of a single aggregate. Returns a page of orders with customer, line count and total, plus a nextCursor when more remain. Shows an interactive orders table in clients that support widgets.",
      inputSchema: z.object({
        dateFrom: z.string().optional().describe("Inclusive start date, YYYY-MM-DD."),
        dateTo: z.string().optional().describe("Inclusive end date, YYYY-MM-DD."),
        customerId: z.string().optional().describe("Only orders for this customer id."),
        productId: z.string().optional().describe("Only orders containing this product id."),
        limit: z.number().int().min(1).max(50).default(20).describe("Page size, 1-50."),
        cursor: z.string().optional().describe("Cursor from a previous call's nextCursor."),
      }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            orderId: z.string(),
            orderedOn: z.string(),
            customerId: z.string(),
            customerName: z.string(),
            lines: z.number(),
            total: z.number(),
          }),
        ),
        nextCursor: z.string().nullable(),
        pageSize: z.number(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: widgetMeta(ORDERS_TABLE_URI),
    },
    async ({ dateFrom, dateTo, customerId, productId, limit, cursor }) => {
      const params: unknown[] = [tenant.orgId];
      let where = "o.org_id = $1";
      if (dateFrom) {
        params.push(dateFrom);
        where += ` and o.ordered_on >= $${params.length}::date`;
      }
      if (dateTo) {
        params.push(dateTo);
        where += ` and o.ordered_on <= $${params.length}::date`;
      }
      if (customerId) {
        params.push(customerId);
        where += ` and o.customer_id = $${params.length}`;
      }
      if (productId) {
        params.push(productId);
        where += ` and exists (select 1 from sales.order_items i where i.org_id = o.org_id and i.order_id = o.order_id and i.product_id = $${params.length})`;
      }
      if (cursor) {
        params.push(cursor);
        where += ` and o.order_id > $${params.length}`;
      }

      const limitIdx = params.push(limit + 1);
      const sql = `
        select o.order_id, o.ordered_on::text as ordered_on, o.customer_id, c.name as customer_name,
               (select count(*)::int from sales.order_items i where i.org_id = o.org_id and i.order_id = o.order_id) as lines,
               coalesce((select sum(i.quantity * i.unit_price) from sales.order_items i where i.org_id = o.org_id and i.order_id = o.order_id), 0)::float8 as total
          from sales.orders o
          join sales.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
         where ${where}
         order by o.order_id
         limit $${limitIdx}`;

      const rows = await forTenant<OrderRow[]>(
        env,
        tenant,
        (tx) => [tx.query(sql, params)],
      );
      const page = (rows[0] ?? []) as unknown as OrderRow[];
      const hasMore = page.length > limit;
      const slice = hasMore ? page.slice(0, limit) : page;
      const nextCursor = hasMore ? slice[slice.length - 1].order_id : null;

      const orders = slice.map((r) => ({
        orderId: r.order_id,
        orderedOn: r.ordered_on,
        customerId: r.customer_id,
        customerName: r.customer_name,
        lines: Number(r.lines),
        total: Number(r.total),
      }));

      const text =
        orders.length === 0
          ? "No orders matched these filters."
          : `${orders.length} order(s) on this page${nextCursor ? " (more available)" : ""}:\n` +
            orders.map((o) => `- ${o.orderId} Â· ${o.orderedOn} Â· ${o.customerName} Â· ${o.lines} line(s) Â· ${o.total}`).join("\n");

      return {
        content: [{ type: "text", text }],
        structuredContent: { orders, nextCursor, pageSize: orders.length },
      };
    },
  );

  // ---------------------------------------------------------------------
  // get_sales_summary
  // ---------------------------------------------------------------------
  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Summarise the signed-in user's company sales grouped by month, product or customer. Use this for totals and rankings; it returns one row per group, small enough for the model's context. Shows an interactive bar chart in clients that support widgets.",
      inputSchema: z.object({
        groupBy: z
          .enum(["month", "product", "customer"])
          .describe("How to group the summary."),
      }),
      outputSchema: z.object({
        groupBy: z.string(),
        rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
        rowCount: z.number(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: widgetMeta(SALES_CHART_URI),
    },
    async ({ groupBy }) => {
      let sql = "";
      if (groupBy === "month") {
        sql = `
          select to_char(o.ordered_on, 'YYYY-MM') as group_key,
                 round(sum(i.quantity * i.unit_price), 2)::float8 as revenue,
                 count(distinct o.order_id)::int as orders
            from sales.orders o
            join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
           where o.org_id = $1
           group by 1
           order by 1`;
      } else if (groupBy === "product") {
        sql = `
          select p.name as group_key,
                 round(sum(i.quantity * i.unit_price), 2)::float8 as revenue,
                 sum(i.quantity)::int as units
            from sales.order_items i
            join sales.products p on p.org_id = i.org_id and p.product_id = i.product_id
           where i.org_id = $1
           group by p.name
           order by revenue desc`;
      } else {
        sql = `
          select c.name as group_key, c.city,
                 round(sum(i.quantity * i.unit_price), 2)::float8 as revenue,
                 count(distinct o.order_id)::int as orders
            from sales.customers c
            join sales.orders o on o.org_id = c.org_id and o.customer_id = c.customer_id
            join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
           where c.org_id = $1
           group by c.name, c.city
           order by revenue desc`;
      }

      const rows = await forTenant<Record<string, unknown>[][]>(
        env,
        tenant,
        (tx) => [tx.query(sql, [tenant.orgId])],
      );
      const resultRows = (rows[0] ?? []) as Record<string, unknown>[];

      const text =
        resultRows.length === 0
          ? "No sales data yet for this company."
          : `${resultRows.length} group(s):\n` +
            resultRows.map((r) => Object.entries(r).map(([k, v]) => `${k}=${v}`).join(", ")).join("\n");

      return {
        content: [{ type: "text", text }],
        structuredContent: { groupBy, rows: resultRows, rowCount: resultRows.length },
      };
    },
  );

  // ---------------------------------------------------------------------
  // create_order: validated, transactional
  // ---------------------------------------------------------------------
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Create a new order for the signed-in user's company with one or more product lines. Validates the customer and products, copies the current catalogue price into each line as the price paid, and writes the order plus its lines in one transaction. Returns the new order id.",
      inputSchema: z.object({
        customerId: z.string().describe("Customer id the order belongs to."),
        orderedOn: z.string().describe("Order date, YYYY-MM-DD."),
        items: z
          .array(
            z.object({
              productId: z.string().describe("Product id."),
              quantity: z.number().int().positive().describe("Quantity, must be > 0."),
            }),
          )
          .min(1)
          .describe("One or more order lines."),
      }),
      outputSchema: z.object({
        orderId: z.string(),
        lines: z.number(),
        total: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ customerId, orderedOn, items }) => {
      // Validate customer (scoped to this company; runs under RLS).
      const customerRows = await forTenant<{ customer_id: string }[]>(
        env,
        tenant,
        (tx) => [tx.query("select customer_id from sales.customers where org_id = $1 and customer_id = $2", [tenant.orgId, customerId])],
      );
      const customer = (customerRows[0] ?? []) as unknown as { customer_id: string }[];
      if (customer.length === 0) {
        return {
          content: [{ type: "text", text: `Customer ${customerId} not found for this company.` }],
          isError: true,
        };
      }

      // Validate products (scoped to this company; runs under RLS).
      const productIds = items.map((i) => i.productId);
      const foundRows = await forTenant<{ product_id: string }[]>(
        env,
        tenant,
        (tx) => [tx.query("select product_id from sales.products where org_id = $1 and product_id = any($2::text[])", [tenant.orgId, productIds])],
      );
      const found = (foundRows[0] ?? []) as unknown as { product_id: string }[];
      const foundSet = new Set(found.map((r) => r.product_id));
      const missing = productIds.filter((id) => !foundSet.has(id));
      if (missing.length > 0) {
        return {
          content: [{ type: "text", text: `Unknown product(s) for this company: ${missing.join(", ")}` }],
          isError: true,
        };
      }

      const orderId = `ord-${crypto.randomUUID().slice(0, 8)}`;

      // Write order + lines in one transaction, copying list_price into unit_price.
      await forTenant(
        env,
        tenant,
        (tx) => [
          tx.query(
            "insert into sales.orders (org_id, order_id, customer_id, ordered_on) values ($1, $2, $3, $4::date)",
            [tenant.orgId, orderId, customerId, orderedOn],
          ),
          ...items.map((it) =>
            tx.query(
              `insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price)
               select $1, $2, $3, $4, p.list_price
                 from sales.products p
                where p.org_id = $1 and p.product_id = $3`,
              [tenant.orgId, orderId, it.productId, it.quantity],
            ),
          ),
        ],
      );

      // Compute total (scoped to this company; runs under RLS).
      const totalResult = await forTenant<{ total: number }[]>(
        env,
        tenant,
        (tx) => [tx.query("select coalesce(sum(quantity * unit_price), 0)::float8 as total from sales.order_items where org_id = $1 and order_id = $2", [tenant.orgId, orderId])],
      );
      const totalRows = (totalResult[0] ?? []) as unknown as { total: number }[];
      const total = Number(totalRows[0]?.total ?? 0);

      return {
        content: [
          {
            type: "text",
            text: `Created order ${orderId} for customer ${customerId} with ${items.length} line(s), total ${total}.`,
          },
        ],
        structuredContent: { orderId, lines: items.length, total },
      };
    },
  );
}
