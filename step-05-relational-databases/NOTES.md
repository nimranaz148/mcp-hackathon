# Step 05 — Relational databases and normal forms with Neon

**Live server:** `https://learn-mcp-step-05.stockroom-nimra.workers.dev/mcp`

Business data now lives in Neon Postgres instead of Workers KV. Auth stays in D1.
The KV notes tools from steps 2 to 4 are gone (and so is the `NOTES` KV binding),
replaced by a proper sales schema and three read-only tools over it.

## What this step adds

| Piece | What it does | Where |
| --- | --- | --- |
| Neon connection | One HTTP connection per query, no socket to keep alive | `src/db.ts` |
| Migrations | Four numbered SQL files, applied once each, in order | `db/migrations/0001…0004` |
| Migration runner | Applies pending files in one transaction each, records them | `scripts/migrate.mjs` |
| Seed script | Copies the demo company's data into my own company | `scripts/seed-my-company.mjs` |
| `describe_schema` | Tables, columns, keys, constraints and row counts | `src/schema-tools.ts` |
| `answer_business_question` | Ten named questions, ten fixed queries | `src/questions.ts` |
| `compare_designs` | Same question on the flat table and the normalized tables | `src/compare-tools.ts` |

`list_company_members` from step 4 is unchanged. Every tool still resolves the
company from the verified token (`src/tenant.ts`); no tool takes an `org_id`.

## The data: from a spreadsheet to third normal form

The client's export is `staging.flat_sales`: one row per order line, with the
customer's name, email and city and the product's name, category, the category's
manager and the price repeated on every row. 400-ish rows for one year.

Four faults are planted in it on purpose, because a real export has them:

1. **One customer, two cities.** Karachi Foods rows from September on say
   `Lahore`, the earlier ones say `Karachi`.
2. **One product, two categories.** Basmati Rice 25kg is `Grains` until July and
   `Pantry` after it.
3. **One product, two prices**, with no column that explains which is current.
4. **Repeating groups in a cell**: `Sugar 50kg, Tea 500g` in one `product_name`,
   with one combined price for the pair.

### First normal form (1NF)

> Each cell holds one value, and there are no repeating groups.

**What breaks it:** fault 4. `product_name` holds a list, and `unit_price` holds
one price for several products. No query can count how much tea was sold,
because "tea" is a word inside a string.

**The fix** (`0002_first_normal_form.sql`): create `staging.order_lines_1nf` with
one row per product. The rows without a comma pass through unchanged; the three
comma rows are split with `unnest(string_to_array(product_name, ','))` and priced
from the catalogue. Three rows become seven.

**What is still wrong:** the customer's details are still repeated on every line,
and so are the product's, so the other three faults live on.

### Second normal form (2NF)

> In a table with a composite key, every other column depends on the whole key.

**What breaks it:** read `order_lines_1nf` as keyed by
`(org_id, order_ref, product_name)`. Then:

| Column | Depends on | Verdict |
| --- | --- | --- |
| `quantity` | the whole key | stays |
| `line_total` | `quantity × unit_price` | derived, stop storing it |
| `sale_date`, `customer_*` | `order_ref` only | move to an orders table |
| `category_name`, `category_manager`, `unit_price` | `product_name` only | move to a products table |

**The fix** (`0003_second_normal_form.sql`): three tables, each keyed by exactly
what its columns describe — `staging.orders_2nf`, `staging.products_2nf` and
`staging.order_lines_2nf` (quantity only).

This is also where the first two faults get decided rather than copied: the
earliest order wins for a customer's city and for a product's category and price.
That rule matters more than the winner — a normalized design has one place for a
fact, so the disagreement has to be settled once, and then every query agrees.

### Third normal form (3NF)

> No column depends on another non-key column.

**What breaks it:** in `orders_2nf`, `customer_name`, `customer_email` and
`customer_city` depend on the *customer*, not on the order. A customer with 200
orders has their city written 200 times and can disagree with itself — which is
exactly how Karachi Foods ended up with two cities. In `products_2nf`,
`category_name` and `category_manager` depend on the *category*, not the product,
so renaming a category means editing every product in it.

**The fix** (`0004_third_normal_form.sql`): the `sales` schema.

```
sales.categories (org_id, category_id) → name, manager
sales.customers  (org_id, customer_id) → name, email, city
sales.products   (org_id, product_id)  → name, category_id, list_price
sales.orders     (org_id, order_id)    → customer_id, ordered_on
sales.order_items(org_id, order_id, product_id) → quantity, unit_price
```

### The copy we keep on purpose

`order_items.unit_price` breaks 3NF deliberately: it depends on the product in
principle, but the price the customer actually paid must not change when the
catalogue price changes. So the sale keeps the price that was charged, and
`products.list_price` keeps the current one. `price_vs_list_price` is the tool
question that shows both at once.

### Where the tenant sits

`org_id` is not a column bolted on the side: it is the **first column of every
primary key and every foreign key**, as book lesson 19.7 teaches.

- `primary key (org_id, order_id)` and `primary key (org_id, customer_id)` mean
  two companies can both have `cus-karachi-foods` without colliding.
- `foreign key (org_id, customer_id) references sales.customers (org_id, customer_id)`
  means a row cannot point at another company's row: the company has to match on
  both sides.
- Every query in `src/` filters `where org_id = $1`, and `$1` is the company from
  the verified token, never from a tool argument.

Row-level security arrives in step 6; this step's protection is the key design
plus the `org_id` filter in every statement.

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "one category, many products"
    customers  ||--o{ orders   : "one customer, many orders"
    orders     ||--o{ order_items : "one order, many lines"
    products   ||--o{ order_items : "one product, many lines"

    categories {
        text org_id PK
        text category_id PK
        text name
        text manager
    }
    customers {
        text org_id PK
        text customer_id PK
        text name
        text email
        text city
    }
    products {
        text org_id PK
        text product_id PK
        text name
        text category_id FK
        numeric list_price
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date ordered_on
    }
    order_items {
        text org_id PK, FK
        text order_id PK, FK
        text product_id PK, FK
        integer quantity
        numeric unit_price "copy on purpose"
    }
```

`order_items` is the join table that makes the many-to-many between orders and
products work, and each row is one line of one order.

## The three tools

- **`describe_schema`** reads `information_schema` (Postgres's own catalogue) for
  the `sales` schema: columns, types, nullability, primary keys, foreign keys,
  unique constraints, plus a per-company row count. It never reads rows.
- **`answer_business_question`** takes an enum of ten names, not SQL:
  `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`,
  `revenue_by_city`, `average_order_value`, `repeat_customers`, `largest_orders`,
  `price_vs_list_price`, `dormant_customers`. Each is a fixed, parameterized query
  in `src/questions.ts` with `where org_id = $1`.
- **`compare_designs`** runs one of four questions against both
  `staging.flat_sales` and the normalized tables, then lists the anomalies the flat
  design causes (duplicated city, duplicated category, duplicated price, repeating
  group) and how many rows each fact needs in the two designs.

**No tool accepts SQL.** There is no "run a query" tool anywhere in this repo, and
`test/tenant.spec.ts` checks that every question SQL contains `org_id = $1` and no
interpolated value.

## Migrations and the seed

```bash
cd step-05-relational-databases

# apply every pending file to the database in .dev.vars
npm run db:migrate

# see what would run, change nothing
npm run db:migrate -- --list

# copy the demo company's data into my own company
npm run db:seed -- <my-org-id>
```

`public.schema_migrations` records what has run, so a file never runs twice. A
change is always a **new** numbered file, never an edit to an old one.

The seed is idempotent: it deletes my company's rows first, then copies, so
running it twice gives the same result. Find my org id with:

```bash
npx wrangler d1 execute learn-mcp-step-05-auth --remote \
  --command "select id, name, slug from organization"
```

## Decisions

- **Neon's HTTP driver (`@neondatabase/serverless`) in the Worker.** A Worker
  cannot keep a TCP connection between requests, and the HTTP driver sends one
  request per query with nothing to pool. Step 6 adds Hyperdrive and switches to
  the TCP path with pooling.
- **A real connection in the scripts.** `scripts/migrate.mjs` and the seed script
  run on my machine, where a socket is fine, and a socket can send a whole SQL
  file in one round trip inside a `begin … commit`. That is what makes each
  migration atomic.
- **Four migrations, not one.** One per normal form is slower to write and much
  easier to read: each file states the rule, names the columns that break it and
  does the smallest change that fixes it. The walkthrough above is that order.
- **Ids built from names** (`cus-karachi-foods`, `prd-basmati-rice-25kg`) instead
  of uuids, so the migrations and the tool output stay readable. Real systems
  often use uuids; either way the id, not the name, is the key.
- **`line_total` is not stored.** It is `quantity × unit_price`, and a derived
  value that is stored can drift away from its inputs. `compare_designs` still
  shows `line_total` in the flat table, where it is part of the anomaly.
- **The demo company is `demo-company`.** The sample data belongs to it; the seed
  copies it into my own company so my signed-in account sees the same rows.

## Verification

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | **passes** (re-run 2026-12-02) |
| `npx vitest run` | **could not run on this machine**: workerd dies at startup with `0xc0000005` (a stack overflow), the same Windows bug that stops `wrangler types`. The tests are real; they need a machine where the Workers runtime starts. |
| `npm run db:migrate` | **done** — 4 files applied (`0001_flat_sales.sql` … `0004_third_normal_form.sql`) |
| `npm run db:seed -- <org-id>` | **done** — demo company copied into my org (`2210ea7c-854e-4259-8d00-f8446806025c`) |
| D1 migrations (remote) | **done** — `0001_auth.sql` applied (17 commands) |
| `wrangler secret put NEON_DATABASE_URL` | **done** |
| `npm run deploy` | **done** — `https://learn-mcp-step-05.stockroom-nimra.workers.dev` (version 9323fd2d…) |
| Claude connector test | **done** — `describe_schema` (5 tables, 5/20/12/147/295 rows) and `answer_business_question` (monthly sales) verified; screenshots `claude.png`, `claude-2.png` |
| ChatGPT connector test | **done** — same two prompts verified; screenshots `chatgpt.png`, `chatgpt-2.png` |

Live `/mcp` endpoint responds with the proper auth challenge (`401 missing
authorization header`), so the Worker is up.

Remaining manual steps:

1. In Claude: add `https://learn-mcp-step-05.stockroom-nimra.workers.dev/mcp` as a
custom connector, sign in, then run the five prompts in the section below and save
`claude.png`.
2. In ChatGPT (Plugins / developer mode): add the same URL as a custom MCP server
with OAuth and no client id, sign in, run the same five prompts, save `chatgpt.png`.
3. In GitHub Desktop: review the diff, commit, tag `step-05-done`, push origin.
4. Fill the submission form (SUBMITTING.md section 8) with fork URL, step 05 and the
live server URL.

## Testing in Claude and ChatGPT

Add `https://learn-mcp-step-05.stockroom-nimra.workers.dev/mcp` as a custom
connector (Claude) or a custom MCP server with OAuth and no client id (ChatGPT),
sign in, then try:

1. "Explain the sales database to me: what tables are there and how do they relate?"
2. "How did sales go month by month?"
3. "Who are my best customers?"
4. "Which products earn the most?"
5. "Why did the old spreadsheet give Karachi Foods two different cities?"

Screenshots go in this folder as `claude.png` and `chatgpt.png`.

## Run, deploy and commit

```bash
cd step-05-relational-databases
npm run dev                    # local Worker (wrangler dev)
npm run typecheck              # tsc
npm test                       # tests

# one-time, on a fresh Neon branch and a fresh D1
npm run db:migrate
npx wrangler d1 migrations apply learn-mcp-step-05-auth --remote
npx wrangler secret put NEON_DATABASE_URL

npm run deploy
```

Then, from the repo root:

```bash
git add step-05-relational-databases
git commit -m "step-05: Neon Postgres, a 3NF sales schema and read-only data tools"
git tag step-05-done
git push origin main --tags
```

## Reflection

- **What I learned:** I learned that normalization gives each fact one place, so a customer cannot end up with two different cities. I also learned why `unit_price` is deliberately kept on the order line: the price paid must not change when the list price changes.
- **What was hard, and how I got past it:** The flat data had conflicting values, such as two cities for one customer and two categories for one product. Going step by step through 1NF, 2NF and 3NF helped, with one rule to settle conflicts: the earliest order wins.
- **What I will learn next on my own:** I will learn about indexes and query plans in Postgres, to understand how to make queries faster.
