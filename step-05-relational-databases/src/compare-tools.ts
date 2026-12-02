import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { query } from "./db";
import { QUESTIONS, renderRows } from "./questions";
import type { Tenant } from "./tenant";

/**
 * `compare_designs`: the same question, asked of the old flat table and of the
 * normalized tables, side by side, with the anomalies the flat design causes.
 *
 * This is the tool that answers "why did we bother?". The flat table is a copy of
 * the client's spreadsheet (staging.flat_sales); the normalized one is what the
 * server answers from. Where they disagree, the flat design is wrong, and the
 * difference is the whole argument for normal forms.
 */

/** The questions that can be asked of both designs. */
const COMPARABLE = ["monthly_revenue", "top_products", "revenue_by_city", "best_customers"] as const;

type ComparableKey = (typeof COMPARABLE)[number];

/**
 * The flat versions of those four questions, over staging.flat_sales.
 *
 * They read a single table where every fact is repeated, so there are no joins.
 * That is exactly the state the client's spreadsheet was in.
 */
const FLAT_SQL: Record<ComparableKey, string> = {
  monthly_revenue: `
    select to_char(sale_date, 'YYYY-MM')                    as month,
           round(sum(line_total), 2)::float8                as revenue,
           count(distinct order_ref)::int                   as orders
      from staging.flat_sales
     where org_id = $1
     group by 1
     order by 1`,
  top_products: `
    select product_name                                     as product,
           round(sum(line_total), 2)::float8                as revenue,
           sum(quantity)::int                               as units
      from staging.flat_sales
     where org_id = $1
     group by product_name
     order by revenue desc
     limit 5`,
  revenue_by_city: `
    select customer_city                                    as city,
           round(sum(line_total), 2)::float8                as revenue
      from staging.flat_sales
     where org_id = $1
     group by customer_city
     order by revenue desc`,
  best_customers: `
    select customer_name                                    as party,
           customer_city                                    as city,
           round(sum(line_total), 2)::float8                as revenue
      from staging.flat_sales
     where org_id = $1
     group by customer_name, customer_city
     order by revenue desc
     limit 8`,
};

type Anomaly = { kind: string; detail: string };

export function registerCompareTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the normalized design",
      description:
        "Run one question against both the old flat table (staging.flat_sales, which repeats the customer and product details on every line) and the normalized tables the server now uses, and report the differences and the anomalies the flat design causes: one customer with two cities, one product with two categories or two prices, several products crammed into one cell, and how many times each fact is repeated. Use this when the user asks why the design changed, what was wrong with the spreadsheet, or why normalization matters.",
      inputSchema: z.object({
        question: z
          .enum([...COMPARABLE] as [ComparableKey, ...ComparableKey[]])
          .describe(
            "Which question to run on both designs. Choose monthly_revenue for sales over time, top_products for best sellers, best_customers for who spent the most, or revenue_by_city to see the city anomaly.",
          ),
      }),
      outputSchema: z.object({
        question: z.string().describe("The question that was run."),
        normalized: z
          .array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])))
          .describe("The answer from the normalized tables."),
        flat: z
          .array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])))
          .describe("The same answer from the flat table."),
        anomalies: z
          .array(
            z.object({
              kind: z.string().describe("Short name for the anomaly, for example duplicated_city."),
              detail: z.string().describe("One sentence about what was found."),
            }),
          )
          .describe("What the flat design got wrong."),
        flatRows: z.number().describe("Rows in the flat table for this company."),
        normalizedRows: z.number().describe("Rows in sales.order_items for this company."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      const options: unknown[] = [tenant.orgId];

      const [normalized, flat, cityAnomalies, categoryAnomalies, priceAnomalies, repeatingGroups, facts] =
        await Promise.all([
          query<Record<string, unknown>>(env, QUESTIONS[question].sql, options),
          query<Record<string, unknown>>(env, FLAT_SQL[question], options),
          // One customer, several cities: the flat table has no single place to
          // record the answer, so it holds several.
          query<{ name: string; detail: string }>(
            env,
            `select customer_name as name,
                    string_agg(distinct customer_city, ', ' order by customer_city) as detail
               from staging.flat_sales
              where org_id = $1
              group by customer_name
             having count(distinct customer_city) > 1`,
            options,
          ),
          // One product filed under several categories.
          query<{ name: string; detail: string }>(
            env,
            `select product_name as name,
                    string_agg(distinct category_name, ', ' order by category_name) as detail
               from staging.flat_sales
              where org_id = $1
              group by product_name
             having count(distinct category_name) > 1`,
            options,
          ),
          // One product at several prices, with nothing to say which is current.
          query<{ name: string; detail: string }>(
            env,
            `select product_name as name,
                    string_agg(distinct unit_price::text, ', ' order by unit_price::text) as detail
               from staging.flat_sales
              where org_id = $1
              group by product_name
             having count(distinct unit_price) > 1`,
            options,
          ),
          // Repeating groups: several products in one cell.
          query<{ order_ref: string; detail: string }>(
            env,
            `select order_ref, product_name as detail
               from staging.flat_sales
              where org_id = $1 and product_name like '%,%'
              order by order_ref
              limit 10`,
            options,
          ),
          // How many times the flat table repeats what the normalized one stores once.
          query<{ flat_rows: number; normalized_rows: number }>(
            env,
            `select (select count(*)::int from staging.flat_sales where org_id = $1) as flat_rows,
                    (select count(*)::int from sales.order_items where org_id = $1) as normalized_rows`,
            options,
          ),
        ]);

      if ((facts[0]?.flat_rows ?? 0) === 0) {
        return {
          content: [
            {
              type: "text",
              text: "This company has no sales data yet, in either design. Load the sample data with `npm run db:seed <your-org-id>` and try again.",
            },
          ],
          isError: true,
        };
      }

      const anomalies: Anomaly[] = [
        ...cityAnomalies.map((row) => ({
          kind: "duplicated_city",
          detail: `${row.name} appears with more than one city in the flat table (${row.detail}); the normalized design stores one city per customer.`,
        })),
        ...categoryAnomalies.map((row) => ({
          kind: "duplicated_category",
          detail: `${row.name} appears under more than one category (${row.detail}); the normalized design stores the category once, in sales.categories.`,
        })),
        ...priceAnomalies.map((row) => ({
          kind: "duplicated_price",
          detail: `${row.name} appears at more than one price (${row.detail}); the catalogue keeps one current price and each sale keeps the price paid.`,
        })),
        ...repeatingGroups.map((row) => ({
          kind: "repeating_group",
          detail: `Order ${row.order_ref} puts several products in one cell ("${row.detail}"), which breaks first normal form: no query can count or price its parts.`,
        })),
      ];

      const text = [
        `Normalized design (sales schema) — ${question}:`,
        renderRows(normalized),
        "",
        `Flat design (staging.flat_sales) — the same question:`,
        renderRows(flat),
        "",
        `Facts repeated: the flat table has ${facts[0]?.flat_rows ?? 0} rows for this company, and the normalized design needs ${facts[0]?.normalized_rows ?? 0} order lines plus one row per customer, product and category.`,
        anomalies.length === 0
          ? "No anomalies found in this company's flat data."
          : `Anomalies in the flat design (${anomalies.length}):\n${anomalies.map((anomaly) => `- ${anomaly.kind}: ${anomaly.detail}`).join("\n")}`,
        "",
        "The normalized numbers are right because each fact is stored once. Where the flat answer splits a customer or invents a product, that is the anomaly, not a different total.",
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        structuredContent: {
          question,
          normalized,
          flat,
          anomalies,
          flatRows: facts[0]?.flat_rows ?? 0,
          normalizedRows: facts[0]?.normalized_rows ?? 0,
        },
      };
    },
  );
}
