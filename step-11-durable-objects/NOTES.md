# Step 11 — Durable Objects

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 11's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- `src/user-state.ts`: `UserState` Durable Object (SQLite-backed), one per user, named `org:<orgId>:user:<userId>` by `tenantObjectName`. Holds the draft order and a rate-limit window; an alarm clears a draft untouched for 24 h.
- `src/draft-logic.ts`: the rules (add/merge lines, limits, what is missing, staleness, fixed-window rate limit) as pure functions, unit-tested.
- `src/draft-tools.ts`: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` (clears the draft only after the order is saved).
- `src/order-service.ts`: the `create_order` logic extracted, shared by `create_order` and `submit_draft`.
- `src/rate-limit.ts`: `getUserState` and `rateLimited(tenant)`, called first in every write tool (orders, drafts, settings, invite/remove, policy documents, playbook): 20 writes per user per minute, clear retry-after message.
- `wrangler.jsonc`: `durable_objects` binding `USER_STATE` + migration `v1` (`new_sqlite_classes`). The class is exported from `src/index.ts`.
- `tests/user-state.spec.ts`: rules, window, and the object itself in the Workers runtime (two companies, same user id, never share).
- Typecheck passes. The pure logic was also run in Node (20 of 25 calls allowed).

## What happens to the object when no requests arrive

Cloudflare evicts it from memory; its storage stays and the alarm (if set) wakes it at the expiry time. The next request starts it again with the stored draft.

## Screenshots

- `chatgpt.png`: the same server in ChatGPT: `add_to_draft` saves 5 packs of Sugar 5kg for Karachi Foods (total PKR 4,900) and `view_draft` reads the draft back.
- `claude.png`: a draft order built and submitted; the draft lives in the user's Durable Object.
- `claude-2.png`: the rate limit. After about a dozen switches (each one a clear plus a re-add, so roughly 20 changes in a minute) the server answers "Rate limit reached: at most 20 changes per minute. Nothing was changed." with a retry time. After waiting, the same draft was restored.

## Still to do by hand

1. Own D1 id, Neon branch `step-11`, secrets, deploy (the first deploy applies the DO migration).
2. In the dashboard: Workers & Pages -> Durable Objects -> `UserState` (storage and instances).
3. Test: build a draft over several messages, submit, trigger the rate limit; screenshots.

## Reflection

- **What I learned:** I learned that the Worker itself should stay stateless, and state like a draft order or a rate-limit counter belongs in a Durable Object. Its name is built from the verified company and user, never from tool input.
- **What was hard, and how I got past it:** Testing the rate limit by hand took about a dozen draft switches within a minute. The server then blocked further changes with a retry time, and after waiting, the same draft was restored.
- **What I will learn next on my own:** I will look at the `UserState` objects and their storage in the Cloudflare dashboard, to understand how they behave.
