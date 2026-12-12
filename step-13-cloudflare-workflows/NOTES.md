# Step 13 — Durable jobs with Cloudflare Workflows

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 13's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## What is built (code only)

- `src/report-workflow.ts`: `GenerateSalesReport` Workflow. Steps: `check-starter` (re-checks membership) -> `read-page-N` (200 orders per page, each returns only a small aggregate) -> `compute-totals` -> `save-report` -> `wait-for-approval` (`step.waitForEvent`, 7-day timeout) -> `publish` (re-checks that the approver is still an admin and the starter still a member; otherwise the run ends `refused` with a reason). A failure after retries marks the report `failed`.
- `src/report-logic.ts`: page aggregation and merging as pure functions (idempotent by construction), unit-tested.
- `src/report-tools.ts`: `start_sales_report` (returns the run id), `get_report_status` (stage, status, reason, summary; full report only once published), `approve_report` (admin only; the approver id comes from the verified token and travels in the event).
- `src/authority.ts`: `currentRole()`, the run-time membership check.
- `db/migrations/0012_reports.sql`: `sales.reports` with forced RLS (`stage`/`status` updated by the Workflow).
- `wrangler.jsonc`: `workflows` binding `SALES_REPORT`; class exported from `src/index.ts`. Params are the tenant envelope + report id + year.
- Typecheck passes; the report logic was also run in Node.

## Why each step is safe to retry

Page reads only read. `compute-totals` is pure. `save-report` and every status update set absolute values (no counters). `publish` is an absolute update guarded by the authority checks. A step's returned value is stored, so a finished step is not run again after a crash or redeploy.

## While it waits for approval

The instance is paused at `waitForEvent`: nothing runs and nothing is billed for compute. It resumes when `approve_report` sends the event, or ends `expired` after 7 days.

## Authority at run time (tested)

The Workflow asks `currentRole` (`src/authority.ts`) before the actions that matter: at the start (is the starter still a member?) and again at publish (is the approver still an admin, and the starter still a member?), because either may change while it waits up to 7 days. `tests/report-authority.spec.ts` changes membership after the work started and checks the next look sees it: a removed starter is refused, an approver demoted while the report waited is no longer an admin, a member of another company is refused, and a current member or admin is accepted. These run against the real test D1 database in CI.

**A bug these tests were written against:** `currentRole` used to treat every role other than "member" as "admin", so a `viewer` (or any role added later) would have been an admin. It now maps only `admin` and `owner` to admin and `member` to member, and anything else gets no access (this also affects steps 14 to 20, which share the file). The live staging Worker was deployed before this fix and has not been redeployed yet.

## Screenshots

- `chatgpt.png`: the same report in ChatGPT, `pending approval` at the step `waiting-for-approval`.
- `claude.png`: a sales report started as a Workflow.
- `claude-2.png`: the report waiting for approval (a preview with the report id; the full breakdown appears only after approval).
- `claude-3.png`: after an admin approves, the report is "approved and published". The Workflow waited for the approval with `step.waitForEvent` and re-checked the people involved before publishing.

## Still to do by hand

1. Own D1 id, Neon branch `step-13`, migrations, deploy. Watch runs under Workers & Pages -> Workflows.
2. Test: start, follow, approve as admin; try approving as a member (refused); demote the approver mid-wait and see `refused`. To see a retry, temporarily make a page query throw once.

## Reflection

- **What I learned:** I learned that a Workflow saves the result of each finished step, so it does not run again after a crash or redeploy. It can also pause for approval with `step.waitForEvent` without using compute while it waits.
- **What was hard, and how I got past it:** `currentRole` treated every role other than `member` as admin, so a `viewer` could have had admin access. I fixed it so only `admin` and `owner` count as admin, `member` stays a member, and any other role gets no access.
- **What I will learn next on my own:** I will watch Workflow runs in the Cloudflare dashboard and force one step to fail once, to see how retries work.
