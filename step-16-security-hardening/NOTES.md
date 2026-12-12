# Step 16 — Security hardening

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 16's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- `SECURITY.md`: assets, attackers and entry points, 12 ranked risks each with its fix and the test that proves it, known gaps, how to rotate each secret, and a manual check list.
- `src/secure.ts` + `src/security-policy.ts`: one wrapper around `registerTool` so every tool gets: a scope check (`sales:read` < `sales:write` < `sales:admin`, opt-in), a per-user read rate limit (120/min; writes keep their 20/min), an audit row and log line (never arguments or results), and an "untrusted data" note on successful results.
- `src/confirm.ts`: `confirmDestructive` with the SDK's `inputRequired` + `createRequestStateCodec`: sealed `requestState` bound to company + user (+ tool and a hash of the arguments inside), 5-minute expiry, verified by `requestState.verify` before the tool runs; two-call fallback with a sealed `confirmationToken` for clients without elicitation. Applied to `remove_member` (type the email), `cancel_report` (type `CANCEL`) and `add_policy_document` when replacing (type the document id).
- `src/audit-tools.ts`: admin-only `list_audit_log`. `db/migrations/0015_audit_log.sql`: insert-only audit table with forced RLS.
- Input schemas tightened in the order tools (ids bounded, dates validated, at most 50 lines).
- `tests/security.spec.ts`. The sealed-state refusals were also run against the real SDK codec in Node: another user, another company, a different key, a forged body, a bad MAC, garbage and empty state are all refused, and a short key is rejected.
- Typecheck passes.

## Screenshots

- `chatgpt.png`: the audit log read back in ChatGPT (30 recent tool calls, all succeeded).
- `claude.png`: the audit log read back in Claude: tool calls on the company with who, what, outcome (27 succeeded, 1 failed because the plan does not include sales reports). Arguments and results are not recorded.
- `claude-2.png`: a refused request. The user asks to remove `nimranaz14@gmail.com`, a person who belongs to a *different* company. The server refuses: that person is not a member of this company, and nothing changes.
- `ci-tests.png`: the GitHub Actions test report for this step (security, injection and secrets tests).

## Still to do by hand

1. `wrangler secret put REQUEST_STATE_SECRET` (and set it in `.dev.vars`), own D1 id, Neon branch `step-16`, migration 0015, deploy.
2. Run the manual check at the end of `SECURITY.md` in Claude and ChatGPT; note whether each client shows the confirmation form or uses the token fallback.
3. Fill in the test results after `npm test` on Linux/macOS.
## Reflection

- **What I learned:** I learned that sending every tool through one wrapper applies scope checks, rate limits and audit logging consistently. Destructive actions also need a human confirmation that is tied to the company, user, tool and arguments, and expires after 5 minutes.
- **What was hard, and how I got past it:** `npm test` does not run on my Windows machine because of the `workerd` crash, so I relied on CI to run the tests (`ci-tests.png`).
- **What I will learn next on my own:** I will learn how to rotate secrets safely without breaking the live server.
