# TENANCY.md: how Stockroom keeps companies apart

Stockroom's customers are the **tenants**. One deployment of this server serves all of them, so the question is not whether to isolate them but how, and how much isolation each kind of customer is worth.

## 1. The three isolation models

| | Shared tables + row-level security (pool) | Schema per tenant (bridge) | Database / Neon project per tenant (silo) |
| --- | --- | --- | --- |
| **How** | One set of tables; every row has `org_id`; Postgres policies filter by `current_setting('app.tenant_id')` | One Postgres schema per company in a shared database | One database (or Neon project) per company |
| **Isolation** | Strong *if* every table has forced RLS and every query runs inside `forTenant`. A missed table is a leak | Stronger boundary than a `WHERE`, but a wrong `search_path` is still one bug away | Strongest: a bug cannot reach another company's database |
| **Cost** | Lowest: one database for everyone | Low, but catalog size grows with tenants | Highest: compute, storage and a connection config per company |
| **Migrations** | Run once | Run once per schema (hundreds of times) | Run once per database (`npm run db:migrate:all`) |
| **Noisy neighbours** | One heavy company slows all of them | Same | None: each has its own compute |
| **Backups / restore** | Restoring one company means surgery on shared tables | Per-schema dump is possible | Point-in-time restore of exactly one company |
| **Compliance** | Fine for most; some contracts forbid shared storage | Rarely accepted as "separate" | Meets data-residency and "dedicated" clauses |

## 2. The decision

- **Most companies: shared tables with row-level security.** It is the cheapest to run and the simplest to migrate, and the database itself (not only our code) enforces the boundary: `ENABLE` + `FORCE` row-level security on every business table, a policy with `USING` and `WITH CHECK` on `app.tenant_id`, the company set per transaction from the verified token, and a connector role with no `BYPASSRLS`.
- **Enterprise tier: a dedicated Neon database.** For customers who pay for it or whose contract demands it. It uses the **same tables, the same policies and the same numbered migrations** (applied by `npm run db:migrate:all`), so a tool cannot tell the difference. RLS stays on even there, as a second guard.
- **Schema per tenant: not used.** It costs a migration per company and still does not give an enterprise customer the separate database they ask for, so it sits between two models without the benefits of either.

A company's tier is a row in `public.tenants` (`org_id`, `tier`, `db_binding`). No row means shared. The tier is looked up once per request, in `resolveTenant`, and the **tenant router** (`src/router.ts`) turns it into a connection. Tools call `forTenant(env, tenant, ...)` and never see which database they reached.

## 3. Every place the server touches company data

| Surface | How it gets the tenant | Isolation |
| --- | --- | --- |
| Business tools (`list_orders`, `get_sales_summary`, `create_order`, `answer_business_question`, `describe_schema`, `compare_designs`) | `Tenant` from the verified token | `forTenant`: company set per transaction, RLS on every table |
| Company tools (`list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`, `list_company_members`) | `Tenant` from the verified token | Settings in Neon under RLS; people tools read and write D1 rows filtered by `tenant.orgId` |
| Settings cache (Workers KV) | Key from `tenantKey(tenant, "settings")` | `org:<orgId>:settings`; the company is always the first segment |
| Auth data (D1) | Membership re-read on **every** request | Removal or demotion takes effect on the next call |
| Background work (steps 12 to 16) | `TenantEnvelope { orgId, userId, requestId }` | Handlers re-check the envelope and current membership before touching data |
| Durable Objects (step 11) | `tenantObjectName(tenant)` | `org:<orgId>:user:<userId>` or `org:<orgId>` |
| Logs | Start every field with the company (`org:<orgId>`), never log rows | |

## 4. How a request gets its tenant

1. `requireMcpAuth` verifies the bearer token (signature, issuer, audience, expiry).
2. `resolveTenant` reads the company from the token's `org_id` claim, then **re-checks in D1** that the user is still a member of that company and reads their *current* role. No row, no access (403).
3. The router looks the company up in `public.tenants` and attaches `{ tier, dbBinding }`.
4. The `Tenant` is passed to every tool. **No tool accepts an `orgId` or `userId` as input.** People are named by email, and only inside the caller's own company.

A token speaks for **one company for its whole life**, chosen when the user connects. `list_my_companies` tells the user to reconnect to work elsewhere; no tool switches the company.

## 5. A company's life

- **Create:** a person who signs up with no invitation gets a personal company, with the `admin` role.
- **Invite:** an admin calls `invite_member` (email + role). The invitation is a pending row, valid for 7 days. When that person signs up with the email, they join automatically.
- **Switch:** reconnect the server and choose the other company (one token, one company).
- **Remove:** an admin calls `remove_member`. The membership row is deleted, so the person's next call is refused, even though their token is still valid. Refused for yourself and for the last admin.
- **Close:** not a tool in this step. A closed company is removed by an operator (delete its members, then its rows, then its `tenants` row); a dedicated database is simply dropped.

## 6. Known gaps (said plainly)

- **Invitations match by email, and emails are not verified here.** Someone who signs up with an invited address before the real person would join that company. A production server must require a verified email first. This is a real gap, kept visible rather than hidden.
- **Registering a dedicated company** is an operator action (`npm run db:tenant`), done with the owner role. There is no tool for it, on purpose.
- **Per-company single sign-on** (the optional prompt 6) is not implemented; it needs a real identity provider to configure. See the section below.

## 7. Optional: per-company single sign-on

Not built. With Better Auth's `@better-auth/sso` plugin, a company's OIDC provider is **registered against its organization** (`organizationId` on the provider), so a person who signs in through it is added to that company with the `member` role. This differs from a plain social login, which creates a person with no company. If someone belongs to two companies, the token still names exactly one, chosen at connect time, so signing in through company A's provider can never reach company B.

## 8. Test results

`tests/tenancy/` (run with `npm test`, in Workers runtime on Linux/macOS or CI):

| Attempt | Result expected | Where |
| --- | --- | --- |
| Removed member's still-valid token | Refused on next call | `context.spec.ts` |
| Demoted admin | Loses admin tools on next call | `context.spec.ts` |
| Token naming a company the user never joined | Refused | `context.spec.ts` |
| User in two companies | Each token reaches exactly one | `context.spec.ts` |
| Tool argument naming a company or user | No tool schema has one | `isolation.spec.ts` |
| Guessed KV key / forged key part | Other company's settings unreadable; forged part rejected | `isolation.spec.ts`, `helpers.spec.ts` |
| Table without forced RLS | Every created table must be in an RLS list | `isolation.spec.ts` |
| Dedicated binding missing or misnamed | Fails closed, never falls back to shared | `router.spec.ts` |
| Query with its `WHERE` clause removed | Returns nothing of another company | `live.spec.ts` (needs databases) |
| Write for another company | Rejected by `WITH CHECK` | `live.spec.ts` |
| No company set | Zero rows | `live.spec.ts` |
| Dedicated company's rows in the shared database | None | `live.spec.ts` |

**Results of the last run** (GitHub Actions, Linux, Workers runtime; run 6232669):

- **65 tests passed, 5 skipped, 0 failed**, across 7 test files.
- The 5 skipped are the live suite (`tests/tenancy/live.spec.ts`): it needs a shared and a dedicated Neon database, both reached as the connector role, and skips itself without them. It has **not** been run: no dedicated-tier database was created in this bootcamp run. The dedicated tier is therefore implemented and unit-tested (router, fail-closed binding, tier lookup) but not exercised against a real second database.
- Everything else passed, including: removed member's token refused on the next call, demoted admin loses admin tools, a token naming another company refused, no tool schema accepts a company or user id, every created table is under forced row-level security, KV keys are company-scoped, and a dedicated binding that is missing or misnamed fails closed.
- By hand, in Claude: a second user in a second company asks for recent orders and gets "No orders matched", while the first user sees their 152 orders (`claude-3.png`).
