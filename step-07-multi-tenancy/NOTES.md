# Step 07 — Multi-tenancy

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 07's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- `TENANCY.md`: isolation-model comparison and the decision (shared + RLS, dedicated Neon database for enterprise).
- `src/tenant.ts`: `Tenant { orgId, userId, role, tier, dbBinding }`, `tenantKey`, `tenantObjectName`, `TenantEnvelope`.
- `src/router.ts`: tenant router (`lookupRoute`, `connectionStringFor`), fails closed if a dedicated binding is missing.
- `src/db.ts`: `forTenant(env, tenant, build)` now routes by tenant.
- `src/company-tools.ts`: `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`.
- `db/migrations/0006` (tenants + company_settings, RLS) and `0007` (RLS on the staging tables, a gap from step 6).
- `scripts/migrate-all.mjs` (`npm run db:migrate:all`) and `scripts/register-tenant.mjs` (`npm run db:tenant`).
- `tests/tenancy/`: cross-tenant suite (the live part needs two databases).
- Typecheck passes (`tsc --noEmit`).

## Screenshots

- `claude.png`: `list_my_companies` for the first user (company with 152 orders).
- `claude-2.png`: `get_company_settings`.
- `claude-3.png`: a **second user, in a different company**, asks for recent orders and gets "No orders matched": the first user's orders are invisible to them. Together with `claude.png` this shows two users in two companies, each seeing only their own data. (`nimranaz148+inv@gmail.com` has 152 orders, `nimranaz14@gmail.com` has 0 in the staging database.)
- `chatgpt.png`: the same server in ChatGPT.
- The cross-company *refusal* (guessing another company's id) is covered by the tests in `tests/tenancy/` and `test/matrix.spec.ts` (see `TENANCY.md`); it was not repeated by hand in a client.

## Still to do by hand (credentials, deploy, accounts)

1. Create this step's D1 database and paste its id in `wrangler.jsonc` (it still has step 6's id).
2. Create Neon branch `step-07`, run `npm run db:migrate` (or `db:migrate:all`) and set `NEON_DATABASE_URL`.
3. Create the dedicated Neon database + Hyperdrive configs, register it with `npm run db:tenant`.
4. Set secrets, deploy, test in Claude and ChatGPT with two users in different companies.
5. Run `npm test` on Linux/macOS (workerd crashes on this Windows machine).

## Reflection

- **What I learned:** I learned that most tenants can share tables protected by RLS, while an enterprise customer can get a dedicated database for stronger isolation. The company must always come from the verified token, never from tool input.
- **What was hard, and how I got past it:** The staging tables had been left without RLS in step 6. Migration `0007` closed that gap.
- **What I will learn next on my own:** I will learn to set up a dedicated Neon database with Hyperdrive and register it in the tenant router.
