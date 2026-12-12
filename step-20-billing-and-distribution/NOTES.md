# Step 20 — Billing and distribution

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 20's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- `db/migrations/0016_billing.sql`: `public.plans` (free / pro / business), `sales.company_plan` (forced RLS), `public.billing_links` and `public.stripe_events` (deliberately outside RLS, explained in the migration and BILLING.md).
- `src/billing-logic.ts` (pure, unit-tested and run in Node): plans, usage, "all or nothing" consumption, large-share rule, **Stripe signature check**, and `decideEvent` (duplicate, unknown company, older event, plan change, cancellation).
- `src/billing.ts`: `meter()`, `planAllows()`, Stripe Checkout session creation over the REST API (recorded in `billing_links`), and `POST /stripe/webhook` (verify signature -> find company from OUR record -> apply -> Durable Object -> record event id last).
- `src/user-state.ts`: the company's object (`org:<orgId>`) holds the plan and monthly usage (`useUnits` counts one call at a time).
- `src/secure.ts`: the plan check at the start of **every** tool call (except `get_my_plan`, `upgrade_plan`); also copies each tool's `title` into `annotations.title` (directory requirement).
- `src/billing-tools.ts`: `get_my_plan` (with the `PlanStatus` widget) and admin-only `upgrade_plan` (URL-mode elicitation where supported, plain link otherwise; the plan changes only when Stripe's webhook says so). No card field anywhere.
- Plan features enforced: `bulk_import_orders`, `start_sales_report`, `generate_sales_report` check the plan and cost units; the import consumer and the report Workflow **re-check the plan at run time**, so a cancellation stops queued work. A report using a large share of the allowance asks for a typed `YES` first.
- `BILLING.md`, `DISTRIBUTION.md` (completed checklist, privacy and terms **drafts**, reviewer-account plan, and a list of what is still missing), `tests/billing.spec.ts`.
- Typecheck passes (Worker and widgets); widgets build; billing logic run in Node.

## Housekeeping done in this step

- `test/matrix.spec.ts` in steps 07-20 now scans every source file that registers a tool or touches business data (it had stayed on a list of four files); `tests/tenancy/isolation.spec.ts` now also recognises `alter table ... force row level security` (later migrations use it) and lists the billing exceptions.

## Stripe test mode: what was run, in order (this is the real flow)

1. `scripts/stripe-setup.mjs` (test keys only, it refuses anything that is not `sk_test_`) created the Pro and Business products and monthly prices, created the webhook endpoint for `/stripe/webhook` with the three events (`checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`), sent `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` to Cloudflare as Worker secrets (not printed), wrote the price ids into the staging vars and set staging `DEFAULT_PLAN` to `free`. The staging Worker was redeployed.
2. **Limit reached** (`claude-7.png`): the company is on **Free**, "242 of 200 units used (100%)", "Bulk imports not included · Reports not included", with the upgrade buttons. (The 242 units were used earlier while the demo ran on the Business plan.)
3. **Upgrade** from the chat: the admin asked to upgrade to Business, Claude opened Stripe Checkout, and the payment was made with Stripe's test card.
4. **After the upgrade** (`claude-8.png`): `get_my_plan` says **Business**, "242 of 50,000 units", "Bulk imports included · Reports included". The plan changed only because Stripe's webhook told the server so; the server verified the signature and found the company from its own record of the Checkout session.

5. **In ChatGPT** (`chatgpt-2.png`): the same company shows the Business plan with the `PlanStatus` widget, "242 of 50,000 units".

Not tested here: cancelling the subscription in Stripe and watching queued work stop (covered by unit tests only), and a second company's plan staying unchanged (covered by tests, not repeated by hand).
## Still to do by hand (credentials, accounts)

1. Stripe **test mode** account: create the Pro and Business products and prices, put the price ids in `wrangler.jsonc` `vars` (replace `price_TODO`), `wrangler secret put STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, add the webhook endpoint (`/stripe/webhook`, events: `checkout.session.completed`, `customer.subscription.deleted`, `customer.subscription.updated`).
2. Own D1 id, Neon branch, migrations (0016), deploy.
3. Test-mode purchase with the test card; hit the free limit, upgrade, check `get_my_plan`; cancel in Stripe and watch an import or report stop.
4. Work through the "still missing" list in `DISTRIBUTION.md`; screenshots; project defence is not a milestone for this step.
## Reflection

- **What I learned:** I learned that the plan should change only after a verified Stripe webhook, not just because the user asked to upgrade. Queued work must also re-check the plan when it runs.
- **What was hard, and how I got past it:** Connecting plans, limits and Stripe takes several linked pieces. I tested the flow in Stripe test mode: the Free limit blocked paid features, and after a test-card payment the plan changed to Business.
- **What I will learn next on my own:** I will cancel a test subscription in Stripe and check that queued imports and reports really stop.