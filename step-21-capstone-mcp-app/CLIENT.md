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

## Discovery notes

**Status, said plainly: no real client has been interviewed yet.** What follows are the *assumptions* this build was designed from (a small distributor of everyday goods, about 10 staff, one stockroom), written as questions to confirm in a real 15-minute conversation. None of it is a client's own words.

| Question to ask | What the build assumes until a client answers |
| --- | --- |
| How do you track stock today? | A notebook or a spreadsheet, updated at the end of the day |
| What takes the most time? | Counting, and deciding what to reorder and from whom |
| What did running out cost you last time? | Lost sales for a few days on a fast-moving item |
| Who decides a reorder, and is there a limit? | A manager approves large orders; staff can raise them |
| If one thing were easier tomorrow? | "Tell me what to reorder this week" |

## Proposal

Stockroom Inventory: ask Claude or ChatGPT in plain words and get the right screen (stock table, reorder form, purchase-order card, dashboard). Staff record movements and raise orders; managers approve with a typed confirmation. Price and setup are in the section above. Delivery: a demo company first, then the client's own products and suppliers loaded, then a week of use before the playbook (reorder rules) is tuned.

## Demo feedback

**Not collected yet.** To fill in after a real demo: what the client understood, what confused them, what they would use first, and **what they asked for that is not here** (that list becomes the next release). Price reaction to the Starter and Standard plans: not asked yet.

## Acceptance test

The test a client would run themselves. **Status: not run with a client.** What *has* been checked is in `TEST-PLAN.md` and in the automated tests (CI green): the criteria below are met by the tests, not yet accepted by a person.

| Criterion | Met by the automated tests | Accepted by a client |
| --- | --- | --- |
| Asking "what is running low?" shows only my company's low items | yes | not yet |
| Recording a sale never takes stock below zero | yes | not yet |
| A purchase order is approved or cancelled only after the manager types the word | yes | not yet |
| A member cannot approve; a removed person is refused on the next call | yes | not yet |
| Company A never sees company B's stock | yes (cross-tenant suite) | not yet |

## Simulated client rehearsal (AI role-play, NOT a real client)

**Tariq is fictional. An AI was asked to play a skeptical owner of a small food wholesaler in Karachi (8 staff, about 250 products) and answer the discovery questions, react to the demo and the price. Nothing below is evidence from a real person or a real business.** It is kept here as preparation for the real conversation: the objections and the missing-features list are *hypotheses to test*, not findings. The sections above stay open until a real client has answered.

**How he says he tracks stock:** a warehouse notebook and an Excel sheet updated in the evening, a day or two behind; the storekeeper is the real source. **Where the time goes:** a Monday walk of the warehouse, then ringing about ten suppliers, around two hours. **A cost of running out (his story, not a fact):** cooking oil ran out in a busy month because items went out unwritten, and a few shops bought elsewhere. **Who decides a reorder:** the owner; the storekeeper may order from a regular supplier up to about 100,000 rupees, and that limit is not written anywhere.

**What he finds clear:** the low-stock table, the reorder form per supplier (it looks like his Monday list), and the record of who did what. **What confuses him:** where to type, whether it is Claude, ChatGPT or "your software", whether staff need accounts, what a "tool call" is, and what happens if the screen and the assistant disagree. **His three concerns:** the AI inventing numbers, staff mistakes (a wrong quantity, a sale entered twice: can it be undone?), and who can see his suppliers and rates (and getting his data back if he leaves).

**What he would ask for that is not in the product (candidates for the next release, to confirm with a real client):**
- Urdu or Roman Urdu
- a customer ledger (credit given to shops)
- sales invoices and delivery challans, to print or send on WhatsApp
- ordering and alerts through WhatsApp
- batch and expiry tracking, and unit conversion (sack, carton, kg)
- working on weak internet, and importing the current Excel sheet

**His reaction to the price (role-play):** Starter at 59 USD is acceptable if it saves about a day a week; Standard at 149 USD is too much for 8 staff who do not need 50 users; the 400 USD setup is painful. He would say yes to a free first month on his own data, a halved or waived setup, payment in rupees by bank transfer, a written promise that he can export his data, and monthly cancellation with no lock-in.

**What he would check himself (not run, so no result is claimed):** sell 5 sacks and repeat the same sale to see whether it warns about a duplicate; try to remove more than he has; log in as staff and try to approve an order or read the audit log; ask for a stock figure he knows and for a product that does not exist, to see whether the assistant invents an answer.

**What this changes in the plan, if a real client says the same:** a 14-day trial on the client's own data, a lighter plan for under ten users, a data-export promise in the contract, and a short "how to use it" page that says where to type and what the assistant can and cannot see.