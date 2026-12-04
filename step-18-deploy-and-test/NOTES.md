# Step 18 — Production deploy and cross-client testing

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> Staging only. The `staging` environment pattern of this step was used for the combined build of steps 06 to 20 (the step 20 code, which contains everything in this step), deployed once to this staging Worker. The `production` environment, the custom domain, the GitHub approval gate and the practice rollback are **configured and documented but not done yet**. Screenshots for this step are not taken: the step adds no new tool, only environments, a pipeline and documents.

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

## Still to do by hand (credentials, accounts, deploy)

1. Create the resources named in `wrangler.jsonc` for staging and production: D1 databases (paste ids), the queues and dead-letter queues, Neon `staging` and `production` branches, Hyperdrive configs.
2. `wrangler secret put BETTER_AUTH_SECRET|NEON_DATABASE_URL|REQUEST_STATE_SECRET --env staging` and `--env production`.
3. GitHub: secrets and variables listed at the top of the workflow; create the `staging` and `production` environments and add yourself as required reviewer on production.
4. Custom domain: add the domain to Cloudflare, set `BETTER_AUTH_URL` and the `routes` entry for production.
5. Run `TEST-PLAN.md` in the three clients; do the practice rollback in `RELEASE.md` and record the time.
6. Project defence (milestone: steps 4, 8, 10, 15, 18, 21).