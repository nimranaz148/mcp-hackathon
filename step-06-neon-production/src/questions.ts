import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import type { Tenant } from "./tenant";

/**
 * `answer_business_question`: ten named questions, ten queries we wrote.
 *
 * The model chooses a NAME, never a query. Every statement below is fixed, takes
 * the caller's company as $1, and is written to be read: no dynamic SQL, no
 * string concatenation, and no way to reach another company's rows even if the
 * model tries, because `org_id = $1` is in every one of them.
 *
 * Numeric totals are cast to float8 so they arrive as JSON numbers rather than
 * Postgres's numeric-as-string, which keeps what the model says about them exact.
 */

/** One named question: what it means, the SQL, and the words used in the summary. */
type Question = {
  title: string;
  description: string;
  sql: string;
};

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue by month",
    description: "Revenue, order count and average order value for each month, oldest first.",
    sql: `
      select to_char(o.ordered_on, 'YYYY-MM')                                        as month,
             round(sum(i.quantity * i.unit_price), 2)::float8                        as revenue,
             count(distinct o.order_id)::int                                         as orders,
             round(sum(i.quantity * i.unit_price) / count(distinct o.order_id), 2)::float8
                                                                                     as average_order_value
        from sales.orders as o
        join sales.order_items as i on i.org_id = o.org_id and i.order_id = o.order_id
       where o.org_id = $1
       group by 1
       order by 1`,
  },
  top_products: {
    title: "Top products by revenue",
    description: "The five products that earned the most, with units sold and current list price.",
    sql: `
      select p.name,
             round(sum(i.quantity * i.unit_price), 2)::float8 as revenue,
             sum(i.quantity)::int                            as units,
             p.list_price::float8                            as list_price
        from sales.order_items as i
        join sales.products as p on p.org_id = i.org_id and p.product_id = i.product_id
       where i.org_id = $1
       group by p.name, p.list_price
       order by revenue desc
       limit 5`,
  },
  best_customers: {
    title: "Best customers",
    description: "The five customers who spent the most, with their city and number of orders.",
    sql: `
      select c.name,
             c.city,
             round(sum(i.quantity * i.unit_price), 2)::float8 as revenue,
             count(distinct o.order_id)::int                  as orders
        from sales.customers as c
        join sales.orders as o on o.org_id = c.org_id and o.customer_id = c.customer_id
        join sales.order_items as i on i.org_id = o.org_id and i.order_id = o.order_id
       where c.org_id = $1
       group by c.name, c.city
       order by revenue desc
       limit 5`,
  },
  revenue_by_category: {
    title: "Revenue by category",
    description: "Revenue and units for each product category, with the manager who owns it.",
    sql: `
      select cat.name                                  as category,
             cat.manager,
             round(sum(i.quantity * i.unit_price), 2)::float8 as revenue,
             sum(i.quantity)::int                      as units
        from sales.order_items as i
        join sales.products as p on p.org_id = i.org_id and p.product_id = i.product_id
        join sales.categories as cat on cat.org_id = p.org_id and cat.category_id = p.category_id
       where i.org_id = $1
       group by cat.name, cat.manager
       order by revenue desc`,
  },
  revenue_by_city: {
    title: "Revenue by customer city",
    description: "Revenue and customer count for each city. Every customer has exactly one city here.",
    sql: `
      select c.city,
             round(sum(i.quantity * i.unit_price), 2)::float8 as revenue,
             count(distinct c.customer_id)::int               as customers
        from sales.customers as c
        join sales.orders as o on o.org_id = c.org_id and o.customer_id = c.customer_id
        join sales.order_items as i on i.org_id = o.org_id and i.order_id = o.order_id
       where c.org_id = $1
       group by c.city
       order by revenue desc`,
  },
  average_order_value: {
    title: "Average order value",
    description: "One row: total revenue, number of orders, and the average value of an order.",
    sql: `
      select round(avg(per_order.total), 2)::float8  as average_order_value,
             count(*)::int                          as orders,
             round(sum(per_order.total), 2)::float8 as total_revenue
        from (
          select o.order_id, sum(i.quantity * i.unit_price) as total
            from sales.orders as o
            join sales.order_items as i on i.org_id = o.org_id and i.order_id = o.order_id
           where o.org_id = $1
           group by o.order_id
        ) as per_order`,
  },
  repeat_customers: {
    title: "Repeat customers",
    description: "Customers with more than one order, most orders first.",
    sql: `
      select c.name,
             c.city,
             count(distinct o.order_id)::int                  as orders,
             round(sum(i.quantity * i.unit_price), 2)::float8 as revenue
        from sales.customers as c
        join sales.orders as o on o.org_id = c.org_id and o.customer_id = c.customer_id
        join sales.order_items as i on i.org_id = o.org_id and i.order_id = o.order_id
       where c.org_id = $1
       group by c.name, c.city
      having count(distinct o.order_id) > 1
       order by orders desc, revenue desc
       limit 10`,
  },
  largest_orders: {
    title: "Largest orders",
    description: "The five orders with the highest value, with the customer and how many lines each had.",
    sql: `
      select o.order_id,
             o.ordered_on::text                               as ordered_on,
             c.name                                           as customer,
             round(sum(i.quantity * i.unit_price), 2)::float8 as total,
             count(*)::int                                    as lines
        from sales.orders as o
        join sales.customers as c on c.org_id = o.org_id and c.customer_id = o.customer_id
        join sales.order_items as i on i.org_id = o.org_id and i.order_id = o.order_id
       where o.org_id = $1
       group by o.order_id, o.ordered_on, c.name
       order by total desc
       limit 5`,
  },
  price_vs_list_price: {
    title: "Price paid vs current list price",
    description:
      "For each product: the current catalogue price, the average price actually paid, and the spread between the cheapest and dearest sale. This is the copy on purpose at work.",
    sql: `
      select p.name,
             p.list_price::float8                     as list_price,
             round(avg(i.unit_price), 2)::float8      as average_price_paid,
             round(max(i.unit_price) - min(i.unit_price), 2)::float8 as price_spread
        from sales.order_items as i
        join sales.products as p on p.org_id = i.org_id and p.product_id = i.product_id
       where i.org_id = $1
       group by p.name, p.list_price
       order by price_spread desc, p.name
       limit 10`,
  },
  dormant_customers: {
    title: "Dormant customers",
    description:
      "Customers whose last order was 90 days or more before the newest order in the data, most dormant first.",
    sql: `
      with reference as (
        select max(ordered_on) as latest from sales.orders where org_id = $1
      )
      select c.name,
             c.city,
             max(o.ordered_on)::text                            as last_order,
             ((select latest from reference) - max(o.ordered_on))::int as days_since_last_order
        from sales.customers as c
        join sales.orders as o on o.org_id = c.org_id and o.customer_id = c.customer_id
       where c.org_id = $1
       group by c.name, c.city
      having max(o.ordered_on) <= (select latest - 90 from reference)
       order by days_since_last_order desc
       limit 10`,
  },
} as const satisfies Record<string, Question>;

export type QuestionKey = keyof typeof QUESTIONS;

const QUESTION_KEYS = Object.keys(QUESTIONS) as QuestionKey[];

/** One value as a model reads it: numbers unformatted, nulls as "none". */
function cell(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "number") return String(value);
  return String(value);
}

/**
 * Turns rows into a small table the model can quote from. Kept short on purpose:
 * a result set belongs in `structuredContent`, and the text is the summary a
 * person would read in the chat.
 */
export function renderRows(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "No rows matched: this company has no data for it yet.";

  const columns = Object.keys(rows[0]);
  const header = `| ${columns.join(" | ")} |`;
  const divider = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => `| ${columns.map((column) => cell(row[column])).join(" | ")} |`);

  return [header, divider, ...body].join("\n");
}

export function registerQuestionTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question about sales",
      description:
        "Answer one of ten fixed questions about the signed-in user's sales data. Pick the question that matches what the user asked: monthly_revenue (revenue per month), top_products (best sellers by revenue), best_customers (who spent the most), revenue_by_category, revenue_by_city, average_order_value, repeat_customers, largest_orders, price_vs_list_price (price paid versus current catalogue price) and dormant_customers (no order for 90+ days). You cannot pass SQL; each name runs a query this server wrote and reviewed, scoped to the user's company. If no question fits, say which ones exist instead of guessing.",
      inputSchema: z.object({
        question: z
          .enum(QUESTION_KEYS as [QuestionKey, ...QuestionKey[]])
          .describe(
            "Which fixed question to run. Choose by meaning, for example monthly_revenue for \"how did sales go this year?\" and best_customers for \"who buys the most?\".",
          ),
      }),
      outputSchema: z.object({
        question: z.string().describe("The question that ran."),
        title: z.string().describe("A human-readable name for it."),
        rowCount: z.number().describe("How many rows the answer has."),
        rows: z
          .array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])))
          .describe("The answer, one object per row, keyed by column name."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      const chosen = QUESTIONS[question];

      // `chosen.sql` comes from this file's constant table, and `tenant.orgId`
      // is the company from the verified token. Nothing here is model text.
      const result = await forTenant<Record<string, unknown>[][]>(env, tenant.orgId, (tx) => [
        tx.query(chosen.sql, [tenant.orgId]),
      ]);
      const rows = (result[0] ?? []) as Record<string, unknown>[];

      return {
        content: [
          {
            type: "text",
            text: `${chosen.title} — ${chosen.description}\n\n${renderRows(rows)}`,
          },
        ],
        structuredContent: {
          question,
          title: chosen.title,
          rowCount: rows.length,
          rows,
        },
      };
    },
  );
}
