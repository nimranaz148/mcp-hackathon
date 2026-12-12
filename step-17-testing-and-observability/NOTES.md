# Step 17 — Testing and observability

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 17's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- **Test plan** (what each layer catches that the others don't):
  - *Unit tests* (`tests/*.spec.ts`: csv, report logic, event rules, draft rules, retrieval, security policy): fast, no runtime, catch logic mistakes.
  - *Runtime tests* (Durable Object, D1 membership): run in the Workers runtime with real bindings, catch binding and runtime differences.
  - *Integration tests* (`tests/integration/endpoint.spec.ts`): call the Worker over HTTP/MCP, catch wiring (401, discovery, routing, error bodies).
  - *Isolation tests* (`test/matrix.spec.ts`, `tests/tenancy/`, incl. `live.spec.ts` against Neon): catch cross-company leaks.
  - *Evals* (`evals/prompts.json`, `npm run evals`): catch tool descriptions that make the model pick the wrong tool, which no code test can.
- **`evals/`**: 30 prompts (20 manager, 10 staff) with expected first tool (and some arguments); `evals/score.mjs` scores them; `scripts/run-evals.mjs` sends them to the Claude API with the staging server attached through the MCP connector and writes `evals/results.md`. A unit test checks every expected tool really exists.
- **Observability**: `src/trace.ts` (structured JSON logs, `span()`), spans around database, queue, Workflow and embedding calls, `tool_call` line with `errorType` from `src/secure.ts`, Workers Logs and Traces turned on in `wrangler.jsonc`.
- **`OBSERVABILITY.md`**: where to look when something breaks.
- **CI**: `.github/workflows/tests.yml` at the repo root (GitHub only reads workflows from there) runs this step in a matrix with every other step: type-check, widgets type-check, `npm run eval:retrieval`, `npm test`. No secrets needed, and the cross-tenant suite runs on every push.
- Typecheck passes. The eval prompt file was checked against the registered tools (31 tools, all 30 expected tools exist).

## Manual pass and eval results (what was actually run)

| Client | Passed | Notes |
| --- | --- | --- |
| Claude API (`npm run evals`, 30 prompts) | **not run** | no Anthropic API key; the script and scoring are tested, the run is not |
| claude.ai | **23/30** | all 30 prompts run by hand: 7/10 in the first round (read-only), then 16/20 in a second round that included writes (some approvals denied); details in `evals/manual-pass.md` |
| Claude Desktop | not run | |
| ChatGPT | **2/3** | e01 and e11 pass; e27 fail (called `list_orders` instead of `list_recent_events`); details in `evals/manual-pass.md` |

The seven claude.ai failures are e03 and e04 (the model chose `answer_business_question` over `get_sales_summary`), e19 (an extra `list_my_companies` call first), e08 and e10 (it looked up a product or the draft first), e26 (it checked the report status before approving) and e29 (`cancel_report` no longer exists; the tool is `cancel_task`). The causes and the changes to try are in `evals/manual-pass.md`. The second round also found that claude.ai did not ask before `approve_report`, so a report was published without a confirmation from the server; that is a hardening gap to fix, not only an eval result. The manual pass also found a text-encoding bug in the member list: fixed in source and verified on the redeployed staging Worker (version `160d5938`; the member list now reads cleanly).

## Screenshots

- `claude.png`: `list_orders` called from Claude and returning the orders table.
- `chatgpt.png`: the same in ChatGPT.
- `ci-tests.png`: the GitHub Actions test report for this step.
- `trace.png`: one tool call in the Cloudflare dashboard (Observability, an invocation): `POST /mcp`, CPU 18 ms, wall time 621 ms, and under it the calls it made to the `UserState` Durable Object. The D1 queries show in the same trace. **Not shown:** our own `tool_call` JSON log line; in this view the message column came back empty for those rows, so I could not show it, and I did not verify it in the dashboard.
## Still to do by hand

1. Own D1 id, Neon **staging** branch, `ANTHROPIC_API_KEY` / `STAGING_MCP_URL` / `STAGING_MCP_TOKEN` in `.dev.vars`; deploy; `npm run evals`.
2. Run `npm test` on Linux/macOS or let CI do it (workerd crashes on this Windows machine). If a test complains about missing D1 tables, apply `migrations/0001_auth.sql` to the test database in a vitest setup file.
3. In the dashboard: show a log line, a trace and the metrics for a few tool calls; paste a screenshot in this folder.
## Reflection

- **What I learned:** I learned that each kind of test catches a different problem. Evals can show when the model picks the wrong tool from its description, which a normal code test cannot.
- **What was hard, and how I got past it:** I could not run the Claude API evals without an API key, so I did a manual pass instead: 23/30 in claude.ai (all 30 prompts by hand) and 2/3 in ChatGPT. The failures are recorded, and the wrong tool choices still need fixing.
- **What I will learn next on my own:** I will improve the tool descriptions for e03 and e04, then test again to see if the model chooses `get_sales_summary`.
