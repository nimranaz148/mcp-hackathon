# CLIENT.md: Stockroom Inventory, for the client

## What you get

Your staff and managers run the stockroom by asking Claude or ChatGPT in plain words. The right screen appears in the chat.

| They say | What happens |
| --- | --- |
| "What is running low?" | A stock table with low items flagged |
| "What should we reorder this week?" | A reorder form: suggested purchase orders per supplier, quantities adjustable, one click to create each |
| "Show me purchase order po-1a2b3c4d" | A purchase-order card: supplier, lines, total, status |
| "How is the stockroom doing?" | A dashboard: stock value, low-stock count, open orders, value by category |
| "We sold 5 sacks of sugar" / "Pallet of soap water damaged, remove 40" | Stock updated, never below zero, with a record of who did it |
| "Start an order from Golden Foods, add 20 sugar..." (over several messages) | A private draft, submitted when ready |
| "Do the weekly reorder review" | The assistant follows your company's own reorder rules and tells you who must approve |

## Who can do what

- **Staff**: look at stock and suppliers, record sales and adjustments, create and receive purchase orders, build drafts.
- **Managers**: everything staff can, plus **approve** and **cancel** purchase orders, edit the company playbook, invite and remove people, read the audit log.
- Approving, cancelling and removing someone always ask the person to **type a word to confirm**.
- Each company sees only its own data. This is enforced by the database itself, not only by the application.

## What it costs to run (per company per month, with room for growth)

Figures are estimates for a small distributor (about 10 staff, 300 products, 2,000 tool calls and 200 stock movements a month). Replace them with your invoices before quoting.

| Item | Why | Estimate |
| --- | --- | --- |
| Cloudflare Workers (paid plan, shared across all clients) | Runs the server | about 5 USD per month for the account |
| Durable Objects (one object per user) | Purchase-order drafts and rate limits | cents at this volume |
| D1 (sign-in data) | Users, sessions, companies | included in the Workers plan at this size |
| Neon Postgres (shared project, branch per environment) | Business data | 0 to 19 USD per month for the project (free tier for staging) |
| Logs and traces | Searching when something breaks | included up to the free allowance; sampled lower if busy |
| Support and maintenance (your time) | Releases, review of the weekly evals | the main cost |

At this size the platform cost is **under 10 USD per client per month** when a few clients share one deployment, and rises slowly with usage.

## The price

| Plan | Price per company per month | Includes |
| --- | --- | --- |
| Starter | 59 USD | Up to 15 users and 5,000 tool calls a month, standard support |
| Standard | 149 USD | Up to 50 users and 25,000 tool calls, the reorder skill tailored to your rules, onboarding call |
| Custom | quoted | Dedicated database, single sign-on, higher limits |

Setup (one time): 400 USD for loading your products, suppliers and opening stock and for tuning the playbook. This is a **bespoke build invoiced per client**, not self-serve billing: no payment is taken inside the app (see NOTES.md for why Stripe was left out).

Margin check: at the estimate above, one Starter client leaves about 50 USD a month after platform cost before your time; the price should be revisited when usage per client doubles.

## Handover

- This document, `NOTES.md` (decisions and extras), `SECURITY.md` (threat model), `RELEASE.md` (how releases and rollbacks work), `TEST-PLAN.md` (what to check in each client).
- A demo company with sample data (`npm run db:seed -- <orgId> a`).
- A short demo script: low-stock check -> reorder form -> create a purchase order -> a manager approves with a typed confirmation -> receive it -> the stock goes up.