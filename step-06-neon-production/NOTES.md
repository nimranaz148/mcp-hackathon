# Step 06 — Production Data Tools on Neon: Writes and Row-Level Security

**Live server:** `https://learn-mcp-step-06.stockroom-nimra.workers.dev/mcp`

Production-ready data access on top of the step 05 schema: a least-privilege
role, paginated list and summary tools, a transactional write tool, and
row-level security on every business table. Hyperdrive pooling is not set up yet.

## What this step adds

| Piece | What it does | Where |
| --- | --- | --- |
| Least-privilege role | `stockroom_app`: login, no BYPASSRLS, read/write on business tables only | Neon (created via SQL) |
| RLS migration | `0005_row_level_security.sql`: ENABLE + FORCE RLS, per-table policy with `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)`, TRUNCATE revoked | `db/migrations/0005_row_level_security.sql` |
| `forTenant` helper | Opens a transaction, sets `app.tenant_id` from the verified token, runs the tool's queries, commits | `src/db.ts` |
| `list_orders` | Filters (date range, customer, product) with cursor pagination | `src/orders.ts` |
| `get_sales_summary` | Totals grouped by month, product or customer | `src/orders.ts` |
| `create_order` | Validated, transactional insert copying `list_price` into `unit_price` | `src/orders.ts` |
| Data matrix test | Static matrix over the migrations and tool code, with planted bugs it must catch | `test/matrix.spec.ts` |

Every read and write now runs under `forTenant`, so the database enforces the
company boundary even if a query forgets its `WHERE org_id = $1`.

## Verification done here

- `npx tsc --noEmit` passes.
- `npm run db:migrate` applied `0005_row_level_security.sql`.
- Connector role `stockroom_app` has `rolbypassrls = false`; queries with no
  tenant set return zero rows; queries with a tenant set return only that
  company's rows.
- `npm test` cannot run on this Windows machine (workerd crashes with
  `0xc0000005`); run it on Linux/macOS or in CI.
- Deployed to `https://learn-mcp-step-06.stockroom-nimra.workers.dev/mcp`;
  `BETTER_AUTH_SECRET` and `NEON_DATABASE_URL` (connector role) set as secrets;
  unauthenticated `/mcp` returns 401 with `WWW-Authenticate`.
- Paging orders and creating an order were also tried in Claude and ChatGPT
  (`claude.png`, `claude-3.png`, `chatgpt.png`).

## Remaining manual steps

1. (Optional) Create a Hyperdrive binding (caching off) and uncomment it in
   `wrangler.jsonc`; the code already falls back to `NEON_DATABASE_URL`.
2. Commit, tag `step-06-done`, push, and submit the form.

## Reflection

- **What I learned:** I learned that row-level security makes the database itself enforce the company boundary, even if a query forgets `WHERE org_id = $1`. The app also needs a least-privilege role without `BYPASSRLS`, otherwise the policies can be skipped.
- **What was hard, and how I got past it:** `npm test` could not run on Windows because of the `workerd` crash. I checked RLS directly with the `stockroom_app` role: with no tenant set it returned zero rows, and with a tenant set it returned only that company's rows.
- **What I will learn next on my own:** I will learn to set up Hyperdrive with caching off, to understand connection pooling for Postgres on Workers.
