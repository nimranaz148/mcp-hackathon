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
- **CI**: `.github/workflows/step-17-tests.yml` at the repo root (GitHub only reads workflows from there): type-check, `npm run eval:retrieval`, `npm test`. No secrets needed.
- Typecheck passes. The eval prompt file was checked against the registered tools (31 tools, all 30 expected tools exist).

## Manual pass (fill in after deploying)

Run each prompt in `evals/prompts.json` by hand and record pass or fail:

| Client | Passed | Notes (description changes to try for failures) |
| --- | --- | --- |
| Claude API (`npm run evals`) | _/30 | |
| claude.ai | _/30 | |
| Claude Desktop | _/30 | |
| ChatGPT | _/30 | |

## Still to do by hand

1. Own D1 id, Neon **staging** branch, `ANTHROPIC_API_KEY` / `STAGING_MCP_URL` / `STAGING_MCP_TOKEN` in `.dev.vars`; deploy; `npm run evals`.
2. Run `npm test` on Linux/macOS or let CI do it (workerd crashes on this Windows machine). If a test complains about missing D1 tables, apply `migrations/0001_auth.sql` to the test database in a vitest setup file.
3. In the dashboard: show a log line, a trace and the metrics for a few tool calls; paste a screenshot in this folder.