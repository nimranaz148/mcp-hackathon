# Step 15 — Events

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 15's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## Client support (check before testing)

Events (`io.modelcontextprotocol/events`) is Beta. Record here what the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) says for Claude and ChatGPT on the day you test (at the time of writing: no Claude support, webhook-only in ChatGPT). `list_recent_events` is the fallback.

## What is built (code only)

- `db/migrations/0014_events.sql`: `sales.events` (an outbox: the event row is written in the same transaction as the order) and `sales.event_subscriptions` (routing index), both with forced RLS.
- `src/event-defs.ts`: the two events (`order.created`: id, total, customer name; `sales.threshold_reached`: month, total, threshold), poll cursor rules, webhook URL checks (https only, no IPs/localhost/internal names, no credentials), subscription ids, and Standard Webhooks signing/verification. Pure and unit-tested.
- `src/events.ts`: `events/list`, `events/poll` (stateless, the client owns the cursor; first poll returns only a cursor), `events/subscribe` (webhook: validated URL and secret, endpoint must echo a one-time challenge, max 5 per user, TTL up to 24 h) and `events/unsubscribe`, plus the `list_recent_events` fallback tool. `afterOrderCreated` queues delivery and sends `sales.threshold_reached` once per month (claimed through the company's Durable Object `org:<orgId>`, so two orders arriving together cannot both send it).
- `src/event-delivery.ts`: the `sales-events` queue consumer. Looks up subscriptions of the event's company only (RLS), **re-checks the subscriber is still a member** (otherwise deletes the subscription), signs with the secret from the subscriber's own Durable Object, POSTs with a 5 s timeout and no redirects. A failure retries the message (then the dead-letter queue); the `webhook-id` is the same on every try so a receiver can drop a duplicate.
- `src/user-state.ts`: `setSecret/getSecret/deleteSecret` and `claimThreshold`.
- `wrangler.jsonc`: queue `sales-events` + `sales-events-dlq`; `queue()` in `src/index.ts` dispatches by queue name.
- Typecheck passes; the signing and URL rules were also run in Node.

## Deviations from the README, said plainly

- Subscriptions are indexed in Neon (so a company-wide event can find its subscribers), and only each **secret** lives in the user's `UserState` object. The threshold state lives in the company's object (`org:<orgId>`), because a monthly company threshold is company state, not per-user.
- Push (`events/stream`) is not offered: it needs a long-lived stream per client, which a stateless `/mcp` handler does not keep. Poll and webhook are.
- The wire format follows the extension overview and SEP-3415 only; the normative spec is `github.com/modelcontextprotocol/ext-events`. Compare `src/event-defs.ts` and `src/events.ts` with it (error codes especially: unknown events use `-32602`).
- Orders created by bulk import (step 12) do not emit `order.created`.

## Example flow: an event leads to a task and a widget

1. A manager's AI app polls `events/poll` (or receives a webhook) and gets `sales.threshold_reached` for 2026-12.
2. The event only carries `{month, total, threshold}`; it is not an instruction. The app tells the user and offers a follow-up.
3. The user says "yes, review December": the model loads the `monthly-sales-review` skill, calls `generate_sales_report` (a task with the `TaskStatus` widget) and `get_sales_summary` (the `SalesChart` widget). The tools check the caller's rights again.

## Client support status (what was actually seen)

The Events extension (`io.modelcontextprotocol/events`) is Beta. Neither client pushed or polled events by itself in these tests, so the working path in both is the fallback tool `list_recent_events`, which reads the same event feed. I did not re-check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) on the day of testing, so the support status of each client is **not verified here**. The wire formats (poll and webhook) were built from the extensions overview pages only, and are isolated in one file so they can be corrected against the full spec.

## Screenshots

- `claude.png`: "What happened lately? Any new orders?" in Claude: `list_recent_events` returns the new order (ord-9cf31e37, Karachi Foods, 29,500) that was created earlier through the order form, and says no sales-threshold events exist yet.
- `chatgpt.png`: the same question in ChatGPT.

## Project defence

**Not recorded.** This is a milestone step, but I did not record the defence video (no link to add here). It is not claimed anywhere in this repository.

## Still to do by hand

1. `wrangler queues create sales-events` and `sales-events-dlq`; own D1 id; Neon branch `step-15`; migration 0014; deploy.
2. Trigger each event (create an order; set a low threshold with `update_company_settings`); poll with the MCP Inspector; subscribe a test receiver (e.g. a webhook.site-style endpoint that echoes the challenge).
3. Two companies: confirm neither sees the other's events. Project defence (milestone).

## Reflection

- **What I learned:** I learned that an event is only news, not an instruction, so any follow-up tool still checks the user's rights. The outbox pattern saves the order and its event in the same transaction, so one is not saved without the other.
- **What was hard, and how I got past it:** Neither Claude nor ChatGPT polled or received events by itself in my tests. I used the `list_recent_events` fallback tool, which showed the new order from the same event feed.
- **What I will learn next on my own:** I will compare `src/event-defs.ts` and `src/events.ts` with the full `ext-events` spec and test polling in MCP Inspector.
