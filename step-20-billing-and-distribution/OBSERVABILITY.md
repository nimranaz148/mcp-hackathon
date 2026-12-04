# OBSERVABILITY.md: where to look when something breaks

## What is recorded

| What | Where | Fields |
| --- | --- | --- |
| **One line per tool call** (`event: "tool_call"`) | Workers Logs | `org`, `user`, `tool`, `outcome` (`ok`, `error`, `denied`), `errorType`, `ms` |
| **One line per timed step** (`event: "span"`) | Workers Logs | `span` (`db.transaction`, `queue.send`, `workflow.create`, `ai.embed`), `org`, `outcome`, `errorType`, `ms` |
| **The audit table** (`sales.audit_log`) | Neon; read it with the admin tool `list_audit_log` | `user_id`, `tool`, `outcome`, `duration_ms`, `at` |
| **Requests, subrequests, Durable Object, queue and Workflow calls** | Workers Traces | automatic (`observability.traces` in `wrangler.jsonc`) |
| **Queue and Workflow health** | Dashboard: Queues (backlog, retries, dead-letter queue); Workflows (runs, failed steps) | |

Never recorded, on purpose: tool **arguments**, tool **results**, tokens, secrets, connection strings, email addresses, free text a user wrote. `src/trace.ts` only accepts ids and short labels, so there is no way to log more by accident, and `tests/security.spec.ts` fails if a log call names a secret. An error is logged by its **type** (`errorType`), never its message, because messages can carry data.

## Where to look

1. **"The assistant says a tool failed."** Workers Logs, filter `event = tool_call` and `outcome != ok`, newest first. `tool` says which, `errorType` says what kind (`TypeError`, `ProtocolError`, `NeonDbError`...), `ms` says whether it was slow. Cross-check with `list_audit_log`.
2. **"It is slow."** Filter `event = span`, group by `span`, look at p95 `ms`. `db.transaction` slow: check Hyperdrive and the Neon branch (a scaled-to-zero branch wakes slowly). `ai.embed` slow: Workers AI. `queue.send` or `workflow.create` slow: Cloudflare status. Then open a Trace for one slow request to see the same story with subrequests.
3. **"A user says they can't do something."** `outcome = denied`: a missing scope (403), the read or write rate limit, or membership removed. A removed or demoted user shows up as 403 from the `/mcp` wrapper, or as a refused import or report with its reason stored on the row (`sales.imports.refused_reason`, `sales.reports.reason`).
4. **"An import or report never finished."** Imports: `get_import_status`; then the **dead-letter queue** `order-imports-dlq` in the dashboard (messages that failed 3 retries). Reports: Workers -> Workflows -> `generate-sales-report`, open the run, find the failed step; its retries are listed. A report that failed after retries is marked `failed` on its row.
5. **"A webhook receiver says it got nothing."** Queue `sales-events` and `sales-events-dlq`; `span = webhook.deliver`; the subscription may have expired (`events/subscribe` must be refreshed before `refreshBefore`) or been deleted because the subscriber left the company.
6. **"Another company might have seen my data."** Stop and run `tests/tenancy/live.spec.ts` against the database; check `sales.audit_log` for the user's calls; confirm Hyperdrive caching is still **off**.

## Useful queries (Workers Logs)

- Errors by tool, last hour: `event = "tool_call" AND outcome = "error"`, group by `tool`.
- Slowest calls: `event = "tool_call"`, order by `ms` desc.
- Denied calls per user: `outcome = "denied"`, group by `user`.
- Database p95: `span = "db.transaction"`, p95 of `ms`.

## Cost and sampling

Logs and traces are billed by volume. This bootcamp samples 100% (`head_sampling_rate: 1`) so every call is visible. On a busy server lower it (for example `0.1`) and keep the audit table, which is per call and small, as the complete record.

## Alerts worth adding later

A notification when the dead-letter queues are not empty, when `outcome = "error"` exceeds a few percent of `tool_call` lines for ten minutes, and when `db.transaction` p95 passes two seconds.