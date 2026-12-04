import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant, query } from "./db";
import type { Tenant } from "./tenant";

/**
 * `describe_schema`: the model reads the design, not the data.
 *
 * The tables and their keys are not secret; the rows are. This tool only ever
 * reads Postgres's own catalogue (`information_schema`) plus a per-company row
 * count, so a caller cannot use it to look at another company's data.
 */

type ColumnRow = {
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: string;
  ordinal_position: number;
};

type ConstraintRow = {
  table_name: string;
  constraint_type: string;
  constraint_name: string;
  column_name: string | null;
  ref_table: string | null;
  ref_column: string | null;
};

/** The tables of the normalized design, in dependency order. Constants only: never built from input. */
const TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;

export function registerSchemaTools(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales schema",
      description:
        "Explain the sales database: every table in the `sales` schema with its columns, types, nullability, primary key, foreign keys, unique constraints, and how many rows the signed-in user's company has in each. Use this when the user asks how the data is organised, what a table means, why the design has these tables, or before answering a question about the sales data that needs the column names. It returns the design only, never customer rows.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        schema: z.string().describe("The Postgres schema these tables live in."),
        tables: z.array(
          z.object({
            name: z.string().describe("Table name."),
            rowCount: z.number().describe("Rows this company has in the table."),
            columns: z.array(
              z.object({
                name: z.string().describe("Column name."),
                type: z.string().describe("Postgres data type."),
                nullable: z.boolean().describe("Whether the column accepts null."),
                key: z
                  .string()
                  .nullable()
                  .describe("PRIMARY KEY, UNIQUE or FOREIGN KEY when the column takes part in one."),
                references: z
                  .string()
                  .nullable()
                  .describe("For a foreign key, the table and column it points at."),
              }),
            ),
            primaryKey: z.array(z.string()).describe("Columns of the primary key, in order."),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const columns = await query<ColumnRow>(
        env,
        `select table_name, column_name, data_type, is_nullable, ordinal_position
           from information_schema.columns
          where table_schema = 'sales'
          order by table_name, ordinal_position`,
      );

      // Keys come from pg_catalog rather than information_schema, because these
      // keys are composite. For a foreign key like
      // (org_id, customer_id) -> sales.customers (org_id, customer_id),
      // information_schema.constraint_column_usage lists both target columns with
      // nothing saying which source column points at which, so pairing the two
      // sides by constraint name gets it wrong. pg_constraint keeps each side's
      // columns in order (conkey and confkey), so position n on the source pairs
      // with position n on the target.
      const constraints = await query<ConstraintRow>(
        env,
        `select src_table.relname as table_name,
                case con.contype
                  when 'p' then 'PRIMARY KEY'
                  when 'f' then 'FOREIGN KEY'
                  else 'UNIQUE'
                end as constraint_type,
                con.conname as constraint_name,
                src.attname as column_name,
                ref_table.relname as ref_table,
                ref.attname as ref_column
           from pg_constraint as con
           join pg_class as src_table on src_table.oid = con.conrelid
           join pg_namespace as ns on ns.oid = src_table.relnamespace
           left join pg_class as ref_table on ref_table.oid = con.confrelid
           cross join lateral unnest(con.conkey) with ordinality as src_key(attnum, position)
           left join pg_attribute as src
             on src.attrelid = con.conrelid and src.attnum = src_key.attnum
           left join lateral (
             select target.attname
               from unnest(con.confkey) with ordinality as ref_key(attnum, position)
               join pg_attribute as target
                 on target.attrelid = con.confrelid and target.attnum = ref_key.attnum
              where ref_key.position = src_key.position
           ) as ref on con.contype = 'f'
          where ns.nspname = 'sales'
            and con.contype in ('p', 'f', 'u')
          order by src_table.relname, con.conname, src_key.position`,
      );

      // One round trip for all five counts. The table names are this file's own
      // constants, and the only value that comes from the request is $1. Run
      // under forTenant so row-level security sees this company.
      const countsSql = TABLES.map(
        (table) => `select '${table}' as name, count(*)::int as count from sales.${table} where org_id = $1`,
      ).join(" union all ");
      const countsResult = await forTenant<{ name: string; count: number }[][]>(env, tenant.orgId, (tx) => [
        tx.query(countsSql, [tenant.orgId]),
      ]);
      const counts = (countsResult[0] ?? []) as { name: string; count: number }[];
      const countByTable = new Map(counts.map((row) => [row.name, row.count]));

      const tables = TABLES.map((name) => {
        const own = constraints.filter((row) => row.table_name === name);
        const primaryKey = own
          .filter((row) => row.constraint_type === "PRIMARY KEY")
          .map((row) => row.column_name)
          .filter((column): column is string => column !== null);

        return {
          name,
          rowCount: countByTable.get(name) ?? 0,
          columns: columns
            .filter((column) => column.table_name === name)
            .map((column) => {
              const mine = own.filter((row) => row.column_name === column.column_name);
              const foreign = mine.find((row) => row.constraint_type === "FOREIGN KEY");

              // A column can be in more than one key at once: order_items.order_id
              // is the primary key of the line and a foreign key to orders, so it
              // reports both rather than hiding one.
              const labels: string[] = [];
              if (mine.some((row) => row.constraint_type === "PRIMARY KEY")) labels.push("PRIMARY KEY");
              if (foreign) labels.push("FOREIGN KEY");
              if (labels.length === 0 && mine.some((row) => row.constraint_type === "UNIQUE")) {
                labels.push("UNIQUE");
              }
              const key = labels.length > 0 ? labels.join(" · ") : null;

              return {
                name: column.column_name,
                type: column.data_type,
                nullable: column.is_nullable === "YES",
                key,
                references: foreign ? `${foreign.ref_table}.${foreign.ref_column}` : null,
              };
            }),
          primaryKey,
        };
      });

      const text = [
        "The sales schema (each row belongs to your company through org_id, which is part of every key):",
        ...tables.map(
          (table) =>
            `\n${table.name} (${table.rowCount} row(s), primary key ${table.primaryKey.join(", ")})\n` +
            table.columns
              .map(
                (column) =>
                  `  - ${column.name} ${column.type}${column.nullable ? "" : " not null"}` +
                  `${column.key ? ` · ${column.key}` : ""}${column.references ? ` → ${column.references}` : ""}`,
              )
              .join("\n"),
        ),
        "\nRelationships: products belong to one category, orders belong to one customer, and order_items joins orders to products with the quantity sold and the price paid at the time of sale.",
        "The old flat table, staging.flat_sales, is still there: it repeats the customer and product details on every line. compare_designs shows what that costs.",
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        structuredContent: { schema: "sales", tables },
      };
    },
  );
}
