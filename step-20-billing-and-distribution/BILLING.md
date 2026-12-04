# BILLING.md: how plans, limits and payments work

## The plans (stored in Neon: `public.plans`, mirrored in `src/billing-logic.ts`)

| Plan | Price | Units per month | Bulk imports | Reports |
| --- | --- | --- | --- | --- |
| Free | 0 | 200 | no | no |
| Pro | 49 USD | 5,000 | yes | yes |
| Business | 199 USD | 50,000 | yes | yes |

One tool call is one **unit**. Heavy work costs more: a report is 50 units per year it covers, an import is 1 unit per 10 rows. Prices cover the cost of Cloudflare (Workers, Durable Objects, Queues, Workflows, Workers AI) and Neon at the volumes above with room for margin: replace the numbers with your own costs per unit (see `docs/costs-and-cleanup.md`) before charging anyone.

## Who decides, and where

| Question | Decided by | Where |
| --- | --- | --- |
| May this call go ahead? | The **server**, at the start of every tool call (never the model, never a widget) | `src/secure.ts` -> `meter()` -> the company's Durable Object |
| How much has this company used? | One Durable Object per company, named `org:<orgId>`; it counts calls one at a time, so twenty calls at once cannot pass the limit | `src/user-state.ts` (`useUnits`) |
| What plan is the company on? | Neon (`sales.company_plan`, forced RLS) is the record; the Durable Object holds the copy every call checks | the Stripe webhook updates both |
| Did the customer pay? | **Stripe**, telling us through a signed webhook | `POST /stripe/webhook` |

Two tools stay available over the limit, so a user can always see why and upgrade: `get_my_plan` and `upgrade_plan`.

## Paying (outside the chat)

1. An **admin** asks to upgrade. `upgrade_plan` creates a Stripe Checkout session on the server for that company and writes `session id -> company, user, plan` to `public.billing_links`.
2. Clients that support **URL-mode elicitation** are told to open the page; others get a plain link (the fallback). The `PlanStatus` widget's button asks the server for a link and opens it with `app.openLink`. **No card field, checkout or form exists in the chat or in a widget.**
3. The customer pays on Stripe's page.
4. Stripe sends `checkout.session.completed` to `/stripe/webhook`. The handler:
   1. verifies the **signature** on the raw body (HMAC, 5-minute tolerance) before reading anything;
   2. skips an event id it has already processed;
   3. finds the company from **our** `billing_links` row by session id (a subscription event: by subscription id). Metadata and `client_reference_id` are never read;
   4. ignores an event **older** than the plan change already applied (`event_created`);
   5. writes the plan to Neon, then to the Durable Object, then records the event id **last**, so a failure is retried by Stripe and repeats harmlessly.
5. The plan changes **only** now. Returning from Checkout changes nothing (`/billing/success` is a static page).

Cancellation: `customer.subscription.deleted` (or `updated` to `canceled`/`unpaid`) sets the plan to free. Queued imports and running reports re-check the plan at their next step and stop with a reason.

## Large actions ask first

A year-long report that would use at least a quarter of what is left asks for a typed `YES` that states the cost (the sealed confirmation from step 16).

## Test mode

Use Stripe **test mode** and the test card `4242 4242 4242 4242` on Stripe's own page. Forward webhooks locally with the Stripe CLI (`stripe listen --forward-to localhost:8787/stripe/webhook`) and use the `whsec_` it prints.

## A deliberate exception to "every table has RLS"

`public.billing_links` and `public.stripe_events` are not under row-level security (migration 0016 says why): the webhook has no signed-in user and must look a company up by Stripe's own id, after the signature check. Nothing else reads them, and they hold no business data. `tests/tenancy/isolation.spec.ts` lists them as the only exceptions.

## Proof

`tests/billing.spec.ts`: a member cannot upgrade; an event for a session linked to company A cannot change company B (metadata is never parsed); the same event twice changes the plan once; an older event does not undo a newer one; twenty simultaneous calls cannot pass the limit (in the Workers runtime); a cancellation is seen by queued work; no card field exists; Stripe keys are not in the config.