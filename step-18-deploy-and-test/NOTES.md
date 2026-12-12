# Step 18 — Production deploy and cross-client testing

**Live server (production):** https://learn-mcp-step-18.stockroom-nimra.workers.dev/mcp

> **Staging** (https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp, the step 20 build): the `staging` environment was used for the combined build of steps 06 to 20 and deployed to this staging Worker. **Production is done:** it is its own Worker (`learn-mcp-step-18`, link above) with its own D1, queues and Neon branch, and the rollback was practised on it (see "Production" below). What is **not** done: a custom domain, and the GitHub approval gate has not been exercised in a real release.

## What is built (code only)

- `wrangler.jsonc`: three environments from one file. Top level = dev (local only). `env.staging` and `env.production` each repeat **every** binding (Wrangler does not inherit them) with their **own** D1, KV, queues + dead-letter queues, Workflow, Durable Object migration and public URL. Production has a commented custom-domain `routes` entry. Hyperdrive is bound per environment once created.
- `package.json`: `deploy:staging`, `deploy:production` (both build the widgets and name the environment); plain `deploy` refuses. `db:migrate:staging` / `db:migrate:production` (`scripts/migrate-env.mjs`, reads `NEON_DATABASE_URL_STAGING` / `_PRODUCTION`). `npm run smoke -- <url>` (`scripts/smoke.mjs`, no credentials).
- `.github/workflows/step-18-release.yml` (repo root): test -> deploy staging (on merge to `main`) + smoke -> **evals against staging, blocked below a 90% pass rate** (`npm run evals -- --min 0.9`, Anthropic key as a CI secret) -> deploy production behind the `production` environment's **required reviewer** (the manual approval) + smoke.
- `src/index.ts`: queue dispatch uses `startsWith("sales-events")`, because each environment has its own queue names.
- `TEST-PLAN.md`: a checklist for every tool (the 30 eval prompts plus 4 extras) and widget in claude.ai, Claude Desktop and ChatGPT, plus sign-in/company boundary, confirmations, background work and extension-support tables.
- `RELEASE.md`: environments table, versioning and changelog, backward-compatible migrations, release checklist, gradual rollout, what to watch afterwards, rollback and a practice-rollback script. `CHANGELOG.md`.
- `tests/environments.spec.ts`: fails if staging and production share any resource name, miss a binding, hold a secret, or if deploy scripts stop naming the environment.
- Typecheck passes; `wrangler.jsonc` parsed as JSON in Node.

## Housekeeping done this step

The `package.json` of steps 09-17 had `test` (build widgets first), `typecheck` (also type-check widgets) and, in step 17, `evals` scripts that did not get written earlier; they are now all fixed.

## Project defence

**Not recorded.** This is a milestone step, but I did not record the defence video (no link to add here). It is not claimed anywhere in this repository.

## Screenshots (all against the production server)

- `claude.png`: `list_orders` returns the orders table. `claude-2.png`: `get_sales_summary` draws the revenue chart (by month, product, customer). `claude-3.png`: `show_order_form` opens the order form, and an order created from it (`ord-657b59d6`) shows that writing works on production too.
- `chatgpt.png`: the orders table in ChatGPT. `chatgpt-2.png`: the monthly revenue chart in ChatGPT.
- **Production data is separate from staging.** The same questions give different numbers here (for example December 132,580 and a 2026 total of 1,669,660 on production, against 242,860 and 1,769,660 on staging), because production has its own Neon branch and its own sign-in database.
## Production (what was set up and what was checked)

Production is a Worker of its own, `learn-mcp-step-18`, on my Cloudflare account, created with `scripts/setup-production.mjs` (run by me; nothing secret is printed or committed):

- **Its own sign-in database:** D1 `learn-mcp-step-18-auth` (not the staging one), with its own KV namespace for settings.
- **Its own queues:** `order-imports`, `order-imports-dlq`, `sales-events`, `sales-events-dlq`.
- **Its own Neon branch:** `step-18-production`, made by `scripts/neon-production-branch.mjs` through Neon's API. A first try reused an existing branch called `production`; its migrations had "already run", which showed it was shared with an earlier step and staging, so I made a branch of its own instead. A new branch starts as a copy of its parent, so it began with the same tables, roles and sample rows; what is written after that is separate.
- **Its own secrets:** `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` are random and made for production; the Neon connector string is the production branch's `stockroom_app` role.
- `scripts/seed-production.mjs` copied the demo data into the one company on production (the production user table is empty at the start, so I signed up a new user there).

**Smoke test on production:** 5 of 5 ok (front page, 401 without a token, OAuth discovery challenge, protected-resource metadata, unknown path 404).

**Rollback, practised on production (2026-12-07):** I deployed a new version (`673cb57d`), then ran `wrangler rollback --env production --message "practice rollback"`, which put the previous good version (`c99c1f2f`) back on 100% of traffic. The smoke test after it passed 5 of 5, and `wrangler deployments list` shows the rollback as its own entry with the message "practice rollback". Then I deployed again (`a9900705`) so production runs the latest code. A rollback restores the code and its settings; it does not undo anything already written to the database (Wrangler says the same: bound resources such as D1 and Durable Objects are not rolled back).
**Not done, said plainly:** the project defence video; a custom domain; the full 24-prompt test plan (a few prompts per client were run, see Screenshots); and the cross-tenant suite against the production branch (it runs in CI on every push, and its live part needs a second database).

## Still to do by hand

1. Hyperdrive: production still reaches Neon with the connector string held as a Worker secret; the Hyperdrive binding is only a comment. **Not wired, on purpose:** I created two Hyperdrive configs (caching off, `stockroom_app` role) but did not bind them, because `src/db.ts` uses the `@neondatabase/serverless` HTTP driver, and Hyperdrive only works with a TCP driver such as `pg`. Binding it without changing the driver would break every database call. The next step is a `pg` path in `db.ts` (BEGIN, `set_config`, queries, COMMIT) used when `env.HYPERDRIVE` is present, tested on staging before production.
2. GitHub: create the `staging` and `production` environments with a required reviewer on production, and run one real release through the gate.
3. Custom domain: add the domain to Cloudflare, set `BETTER_AUTH_URL` and the `routes` entry for production.
4. Run the rest of `TEST-PLAN.md` in the three clients.
5. Project defence (milestone step): **not recorded yet**, link to be added above.
## Reflection

- **What I learned:** I learned that production needs its own databases, queues and secrets, separate from staging. A rollback restores the earlier code, but it does not undo data already written to the database.
- **What was hard, and how I got past it:** My first try reused a Neon branch called `production` that was already shared with an earlier step and staging. I noticed because its migrations had already run, so I created a separate branch, `step-18-production`.
- **What I will learn next on my own:** I will set up the GitHub approval gate and run one real release from staging to production.
