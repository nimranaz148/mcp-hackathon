# Step 21 — Capstone: Stockroom Inventory

**Live server:** https://learn-mcp-step-21-staging.stockroom-nimra.workers.dev/mcp

> The `staging` environment of `wrangler.jsonc` is what is deployed (Worker `learn-mcp-step-21-staging`, its own D1 database, Durable Object and secrets). The `production` environment is configured but **not deployed yet**: there was no custom domain or approval gate set up in the time available. Data is in the shared Neon project, in the new `inventory` schema.

## Tried against the live server

| Check | Result | Screenshot |
| --- | --- | --- |
| "What is running low?" in Claude | Stock table, 4 products flagged LOW | `claude.png` |
| "Give me an overview of the stockroom" | KPI cards (stock value 481,350, low-stock 4 of 7, open orders), value by category, low-stock table | `claude-2.png` |
| Reorder suggestion, then "Approve purchase order po-4572a0a4" | A draft purchase order (Golden Foods, 289,000) was created, approval asked for the typed order id, a wrong try changed nothing, the right one approved it | `claude-3.png` |
| "What is running low?" in ChatGPT | Same stock table | `chatgpt.png` |

Not tried live: the staff (403) path, the Durable Object draft tools, and the skills with a company playbook. Their rules are covered by the tests in `tests/`, which **pass** (also green in CI, as `CLIENT.md` says). Not yet run: `npm run evals` (the 20 prompts, needs an Anthropic API key) and the 25-prompt manual plan.

## The brief, in one paragraph

Stockroom's customers are small distributors and retailers. Their staff should run the stockroom by asking Claude or ChatGPT: see what is low, get suggested purchase orders, create them, have a manager approve, receive the goods. One deployment serves many companies; each sees only its own data.

## Architecture: requirement -> the simplest technology that meets it

| Requirement | Core or extra | Built as | Why this and not something simpler or heavier |
| --- | --- | --- | --- |
| Remote server, good tools | Core | Workers + `createMcpHandler`; 22 tools with annotations, tight schemas, recoverable errors | The deployment model every client reaches |
| Sign-in, many companies, roles | Core | Better Auth + D1 + organization plugin; **staff** = `member`, **manager** = `admin`/`owner`; membership re-read from D1 on every request | Companies and roles are what the product sells |
| Tenant isolation | Core | Shared tables, `org_id` in every key, forced RLS (`USING` + `WITH CHECK`), company set per transaction by `forTenant`, connector role `inventory_app` without `BYPASSRLS`, Durable Object names from `tenantObjectName` | The database enforces it even if a query forgets its filter |
| Business data | Core | Neon, schema `inventory`, third normal form: stock level is **derived** from `stock_movements`, PO lines copy the unit cost on purpose | No update anomalies; `db/migrations/0001_inventory.sql` explains each choice |
| Screens in the chat | Core | `StockTable`, `ReorderForm`, `PurchaseOrderCard`, `InventoryDashboard` (approved parts: kpi, chart, table), chosen from intent by tool descriptions | Fixed screens for routine work, approved parts for the open question |
| Safe against attack | Core | `SECURITY.md`; token audience (`requireMcpAuth`); scopes; typed confirmation (sealed `requestState`) for approve, cancel and remove; untrusted-data note on every result; injection fixture in the seed data and a test | |
| Proven and observable | Core | `tests/` (unit, runtime, integration, isolation, live), `evals/` (20 prompts), structured logs + spans + audit table | |
| Production | Core | staging/production environments in `wrangler.jsonc`, `.github/workflows/step-21-release.yml` (tests -> staging -> evals gate -> approval -> production -> smoke), `RELEASE.md` with rollback | |
| A price | Core | `CLIENT.md` | |

## The two extras I chose, and why

### Extra 1: Consistent per-user state (Durable Objects)

- **The need.** Staff build a purchase order over several messages ("start an order from Golden Foods", "add 20 sugar", "and the tea"), and the 20-writes-a-minute limit must not be bypassable by firing calls in parallel.
- **Why something simpler isn't enough.** The `/mcp` handler is stateless: memory is gone between calls. KV is eventually consistent (a draft or a counter can be read stale). Neon would work for a draft, but a database row per half-written message is clutter, needs clean-up and costs a round trip on every call; a rate counter in Neon races under parallel calls.
- **What it costs.** One object per active user: cents a month at this volume (requests + a little storage), no idle cost when nobody is using it.
- **Fallback.** `create_purchase_order` takes the whole order in one call.

### Extra 2: Know-how (Skills over MCP)

- **The need.** Every company reorders differently (weeks of stock, who may approve, supplier quirks). The assistant should follow *their* rules without anyone pasting a prompt each week.
- **Why something simpler isn't enough.** Putting the rules in tool descriptions would be shared by every company and bloat every call. A company-wide prompt in the client is per person and not versioned. The skill is served per company (no URI names another company), changes with the playbook (a new digest, so clients ask for approval again), and the weekly procedure lives next to the tools it uses.
- **What it costs.** Nothing to run (a small row per company and one extra query when the skill list is read).
- **Fallback.** Skills support is still rolling out (Beta). `get_company_playbook` returns the same playbook as a plain, read-only tool result, and the dashboard and reorder form work without any skill.

## Extras left out, one line each

- **Resources and prompts**: the catalogue is one `list_products` call away; prompts are rarely used (skills cover starter procedures).
- **Company SSO**: no customer has asked; email sign-in is enough for small distributors.
- **Enterprise tier (dedicated database)**: no customer requires it; shared tables with RLS meet the client's isolation need.
- **Search by meaning**: the product answers questions from tables, not documents.
- **KV cache**: the data is small and always needs to be fresh (stock levels).
- **Background work (Queues)**: counts and price lists are small enough to enter by hand for now; revisit if a client has thousands of SKUs.
- **Workflows**: approval is a single manager click in the chat, not a multi-day process with reminders yet.
- **Tasks**: no job runs long enough to need tracking.
- **Events**: managers can ask for the dashboard; a "stock.low" push would be the first extra to add when a client wants alerts.
- **Self-serve billing**: this is a bespoke build invoiced per client (see `CLIENT.md`); Stripe checkout would add a webhook, secrets and tests for no benefit.
- **Directory listing**: private clients, not a public product yet.

## Fallbacks for clients without an extension

| If the client lacks | What still works |
| --- | --- |
| Skills over MCP | `get_company_playbook`; every tool and screen |
| Elicitation (confirmation form) | A two-call confirmation with a sealed token (same words, same checks) |
| Widgets | Every tool returns a text summary with the same information |

## Built (code only)

- `src/inventory-tools.ts`, `src/purchase-tools.ts`, `src/company-tools.ts`, `src/playbook-tools.ts`, `src/skills.ts` (+ `src/skills/weekly-reorder-review.ts`), `src/audit-tools.ts`, and the platform files (`secure.ts`, `confirm.ts`, `db.ts`, `tenant.ts`, `user-state.ts`, ...).
- `widgets/`: the four screens over the shared library (`KpiCard`, `BarChart`, `DataTable`).
- `db/migrations/0001_inventory.sql`, `scripts/seed-inventory.mjs` (two sample companies; company B's supplier note holds an injected instruction on purpose).
- `evals/prompts.json` (20), `tests/`, `SECURITY.md`, `CLIENT.md`, `RELEASE.md`, `TEST-PLAN.md`, CI workflow.
- Typecheck passes for the Worker and the widgets; widgets build; the planning logic and the static test assumptions were run in Node.

## Sell the work, not the software

*Required reading: [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/) and the three pages after it.*

**What I would sell first:** the weekly reorder. Every Monday morning the shop owner gets ready purchase orders, one for each supplier, so the order goes out before the stock runs out. The owner's biggest headache is not remembering what is about to finish, and the result is easy to see: a purchase order in hand on Monday morning.

**To whom:** a small neighbourhood kiryana store with 2 to 4 staff, selling daily goods like flour, milk, oil, ghee, biscuits and soap. Its accounts usually live in a notebook or on WhatsApp, and the stock is in the owner's head. Today an item sometimes runs out and the customer walks away, and sometimes too much is bought and it expires on the shelf. Placing orders with suppliers also takes time every day. My service fixes both: the right order at the right time, and an early warning for stock that is about to expire.

**Price:** a one-time setup of 150 USD and 29 USD a month, which I lowered from my first idea (400 USD and 59 USD) because a small store would hesitate to pay a large amount at once. On top of that, 3 USD for each purchase order the owner approves, because it is charged only when the shop gets real work. If the service does not work, for example a purchase order is wrong, I will first fix it for free with my own effort. If the problem still is not solved, I will refund that month's fee, because for the first clients their trust matters more than the money.

These prices are my own proposal and have not been tested with a real client yet.

## Still to do by hand (credentials, accounts, deploy, validation)

1. New D1 database (sign-in) and a new Neon project or branch for the data; create the connector role once: `create role inventory_app login password '...' nobypassrls;` then run `npm run db:migrate` with the **owner** URL (it grants the role what it needs).
2. `wrangler secret put BETTER_AUTH_SECRET|NEON_DATABASE_URL|REQUEST_STATE_SECRET` per environment; GitHub secrets and the `production` reviewer (see the workflow header).
3. Create two test companies, `npm run db:seed -- <orgId> a|b`, run `tests/tenancy/live.spec.ts`.
4. `npm run evals` against staging; `TEST-PLAN.md` in claude.ai, Claude Desktop and ChatGPT; screenshots; project defence (milestone).
5. **Validate with a real client**: a 15-minute walkthrough with someone who runs a stockroom; write down what they asked for that is not here (that list is your next release).
## Reflection

- **What I learned:** I learned to choose the simplest technology that meets each need, and to explain why other features were left out. For this inventory app, per-user drafts and company-specific skills were the two extras worth adding.
- **What was hard, and how I got past it:** Fitting the deployment and testing into the available time was hard. I deployed staging and tested the main stock and purchase-order flows; production and some live checks are still pending.
- **What I will learn next on my own:** I will walk through the app with someone who runs a stockroom and note what they need that is missing.
