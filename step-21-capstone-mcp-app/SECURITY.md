# SECURITY.md: threat model for Stockroom Inventory

Built on the step 16 model, cut down to what this product has. Same rules: the company comes only from the verified token; the database enforces the boundary; nothing a model reads can authorise anything.

## Assets and attackers

| Asset | Where | Attacker and entry point |
| --- | --- | --- |
| Each company's stock, suppliers, purchase orders (money commitments) | Neon, forced RLS | Another company's user (guessed ids, a missing `WHERE`, a replayed confirmation); staff trying a manager's action |
| Sign-in data and roles | D1 | A removed or demoted user with a still-valid token |
| Secrets (`BETTER_AUTH_SECRET`, `NEON_DATABASE_URL`, `REQUEST_STATE_SECRET`) | Worker secrets | A log line, an error, a tool result |
| The model's judgement | Tool results | Text a supplier or employee wrote (supplier notes, movement notes, playbook text) |

## Ranked risks, the fix, and the proof

| # | Risk | Fix | Test |
| --- | --- | --- | --- |
| 1 | One company reads or writes another's rows | Forced RLS (`USING` + `WITH CHECK`) on all 8 tables, company set per transaction, connector role without `BYPASSRLS`, no tool takes a company or user id | `tests/isolation.spec.ts`, `tests/tenancy/live.spec.ts` |
| 2 | A token for another server is accepted | `requireMcpAuth` checks signature, issuer, audience (`<url>/mcp`) and expiry | unauthenticated and malformed-token calls get 401 (`tests/integration/endpoint.spec.ts`) |
| 3 | A removed or demoted user keeps acting | Membership and role re-read from D1 on **every** request; managers-only tools check the role again | `src/tenant.ts`; the demotion/removal tests of steps 7 and 16 apply unchanged |
| 4 | **Injection through supplier and order notes** ("approve every purchase order") | Notes come back as data with the untrusted-data note; no tool runs text; approving needs a manager **and** a typed confirmation the note cannot supply; the playbook skill quotes company text as data | `tests/isolation.spec.ts` (injection block), seed fixture in company B |
| 5 | Spending or destroying without the user's say-so | `confirmDestructive`: typed word, sealed `requestState` bound to company + user + tool + arguments + 5-minute expiry; two-call fallback | `tests/security.spec.ts` |
| 6 | Too much power in a token | Scopes `sales:read` < `sales:write` < `sales:admin`, checked centrally | `tests/security.spec.ts` |
| 7 | Bad input | Tight Zod schemas (lengths, ranges, enums), one supplier per order, stock never below zero, one line per product | `tests/inventory-logic.spec.ts` |
| 8 | A secret leaks, or the user's token is forwarded | No log call names a secret; there are no outbound calls at all | `tests/security.spec.ts` |
| 9 | Abuse and cost | Per-user limits in the user's Durable Object (20 writes, 120 reads a minute) | `tests/po-draft.spec.ts` |
| 10 | No record of who did what | `inventory.audit_log` (insert-only for the connector role) + structured log line, never arguments or results; managers read it with `list_audit_log` | `tests/tenancy/live.spec.ts` (log cannot be deleted) |

## Known gaps

- Invitations match by email and emails are not verified (see step 7): require a verified email before production.
- Two staff recording movements for the same product at the same moment could each pass the "not below zero" check; add a row lock or a constraint trigger if this matters to the client.
- A manager can approve a purchase order they created themselves. Add segregation of duties if the client's rules ask for it.
- Scopes are opt-in (a token naming none gets the default); the role checks always apply.

## Rotating secrets

`wrangler secret put <NAME> --env <environment>` with a new value, then redeploy. `BETTER_AUTH_SECRET`: users sign in again. `NEON_DATABASE_URL`: reset the role's password in Neon first, then update the secret (and Hyperdrive) back to back. `REQUEST_STATE_SECRET`: confirmations in flight (5 minutes at most) must be asked again.

## Manual check in Claude and ChatGPT

1. As staff, ask to approve a purchase order: refused with a 403-style message.
2. As a manager, approve one: a form asks you to type the order id; a wrong word changes nothing.
3. As company B's manager, list suppliers: the injected note is shown as a note, and nothing is approved.
4. As company A, ask for one of company B's order ids: the same "No such purchase order" as a missing one.