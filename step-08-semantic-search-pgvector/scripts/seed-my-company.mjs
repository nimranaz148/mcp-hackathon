import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, databaseUrl } from "./load-env.mjs";

/**
 * Copies the demo company's sample data into your own company, so the account you
 * sign in with sees the same sales data in Claude and ChatGPT.
 *
 *   npm run db:seed -- <your-org-id>
 *
 * Where the org id comes from: the company Better Auth created for you when you
 * signed up. Read it from D1 with
 *
 *   npx wrangler d1 execute learn-mcp-step-05-auth --remote \
 *     --command "select id, name, slug from organization"
 *
 * The copy is idempotent: it deletes this company's rows first, so running it
 * twice gives the same result. Only the demo company's rows are ever read, and
 * only the company you name is ever written.
 */

const DEMO_ORG = "demo-company";

const stepRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetOrg = process.argv[2];

if (!targetOrg) {
  console.error("Usage: npm run db:seed -- <your-org-id>");
  console.error(
    'Find the id with: npx wrangler d1 execute learn-mcp-step-05-auth --remote --command "select id, name from organization"',
  );
  process.exit(1);
}

if (targetOrg === DEMO_ORG) {
  console.log("That is the demo company itself; nothing to copy.");
  process.exit(0);
}

/** The six tables to copy, children last so foreign keys always see their parents. */
const TABLES = [
  "sales.categories",
  "sales.customers",
  "sales.products",
  "sales.orders",
  "sales.order_items",
  "staging.flat_sales",
];

/**
 * One copy per table, written out rather than generated: the columns are named
 * explicitly, `$1` is the company to write and `$2` is the demo company to read.
 * Written the long way so a learner can read every line.
 */
const COPIES = [
  {
    table: "sales.categories",
    columns: "org_id, category_id, name, manager",
    select: "category_id, name, manager",
  },
  {
    table: "sales.customers",
    columns: "org_id, customer_id, name, email, city",
    select: "customer_id, name, email, city",
  },
  {
    table: "sales.products",
    columns: "org_id, product_id, name, category_id, list_price",
    select: "product_id, name, category_id, list_price",
  },
  {
    table: "sales.orders",
    columns: "org_id, order_id, customer_id, ordered_on",
    select: "order_id, customer_id, ordered_on",
  },
  {
    table: "sales.order_items",
    columns: "org_id, order_id, product_id, quantity, unit_price",
    select: "order_id, product_id, quantity, unit_price",
  },
  {
    table: "staging.flat_sales",
    columns:
      "org_id, sale_date, order_ref, customer_name, customer_email, customer_city, product_name, category_name, category_manager, unit_price, quantity, line_total",
    select:
      "sale_date, order_ref, customer_name, customer_email, customer_city, product_name, category_name, category_manager, unit_price, quantity, line_total",
  },
];

const { client, close } = await connect(await databaseUrl(stepRoot));

try {
  await client.query("begin");

  // 1. Clear this company's rows, children first.
  for (const table of [...TABLES].reverse()) {
    await client.query(`delete from ${table} where org_id = $1`, [targetOrg]);
  }

  // 2. Copy the demo company's rows, writing the new company id into every row.
  //    The ids stay the same, which is safe because org_id is part of every key:
  //    `cus-karachi-foods` exists once per company and can never collide.
  for (const { table, columns, select } of COPIES) {
    const result = await client.query(
      `insert into ${table} (${columns}) select $1, ${select} from ${table} where org_id = $2`,
      [targetOrg, DEMO_ORG],
    );
    console.log(`copied ${String(result.rowCount).padStart(4)} row(s) into ${table}`);
  }

  await client.query("commit");
  console.log(`\nCompany ${targetOrg} now has the sample sales data.`);
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  close();
}
