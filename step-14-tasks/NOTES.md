# Step 14 — Long-running work with Tasks

**Live server:** https://learn-mcp-step-20-staging.stockroom-nimra.workers.dev/mcp

> **How this was deployed.** To fit the time, steps 06 to 20 were deployed **once**, as a single combined build (the step 20 code, which contains every tool, widget and extension of steps 06 to 19) on the staging Worker above. The screenshots in this folder were taken against that server, so everything this step adds is in it. Step 14's own code is in this folder, at its tag; the other steps' extras are simply also present on the live server.

## Client support (check before testing)

Tasks (`io.modelcontextprotocol/tasks`) is a Beta extension. Record here what you find in the
[client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) for Claude and ChatGPT on the day you test.
Where a client does not support it, the plain tools below do the same job.

## What is built (code only)

- `src/task-wire.ts`: **all** the extension's wire shapes in one file: statuses, `ttlMs`/`pollIntervalMs`, `tasks/get` state with `inputRequests` / `result` / `error`, the form-mode elicitation for the large-report question, and reading `inputResponses`.
- `src/tasks.ts`: `tasks/get`, `tasks/update`, `tasks/cancel` registered with `setRequestHandler`, and the extension declared in capabilities. The task id is the Workflow instance id (the report id) and **every method looks it up in the caller's company under RLS**: another company's id gets the same "Unknown task" as one that never existed. Only the starter may answer a question; cancel is for the starter or an admin and terminates the Workflow instance.
- `src/task-tools.ts`: `generate_sales_report` (`year`, `years` 1-5; opens the `TaskStatus` widget), plus plain-tool fallbacks `confirm_report` (= `tasks/update`) and `cancel_report` (= `tasks/cancel`). Step 13's `start_sales_report` and `get_report_status` are unchanged (status now also returns `question`).
- Workflow (`src/report-workflow.ts`): a report over more than 1 year moves to `input_required` (estimates the order count), waits with `step.waitForEvent` (1 day), then checks the answer came from the starter and that they are **still a member** (else the task is cancelled with a reason).
- `widgets/src/task-status.tsx`: `TaskStatus` widget: polls `get_report_status`, shows the question with Run / Don't run, Cancel, and the finished report.
- `db/migrations/0013_report_tasks.sql`: `input_required` and `cancelled` statuses, `years`, `input_prompt`.
- Typecheck passes for the Worker and the widgets; widgets build.

## Read this before trusting the wire format

The full spec (github.com/modelcontextprotocol/ext-tasks) could not be fetched while building this; the code follows the extension **overview page** only, which does not show every field name (for example whether `tasks/get` nests the task or returns it flat, and the exact `resultType`). `tasks/get` here returns the task state flat. Compare `src/task-wire.ts` with the full spec and the MCP Inspector, and fix only that file.

Also note: this step does not make `tools/call` itself return a `resultType: "task"` result; `generate_sales_report` returns a normal tool result holding the task id, and `tasks/*` then work on that id.

## Authority at run time (tested)

The Workflow asks `currentRole` (`src/authority.ts`) before the actions that matter: at the start (is the starter still a member?) and again at publish (is the approver still an admin, and the starter still a member?), because either may change while it waits up to 7 days. `tests/report-authority.spec.ts` changes membership after the work started and checks the next look sees it: a removed starter is refused, an approver demoted while the report waited is no longer an admin, a member of another company is refused, and a current member or admin is accepted. These run against the real test D1 database in CI.

**A bug these tests were written against:** `currentRole` used to treat every role other than "member" as "admin", so a `viewer` (or any role added later) would have been an admin. It now maps only `admin` and `owner` to admin and `member` to member, and anything else gets no access (this also affects steps 14 to 20, which share the file). The live staging Worker was deployed before this fix and has not been redeployed yet.

## Screenshots

- `chatgpt.png`: the 2026 sales report as a task in ChatGPT, finished building and waiting for an admin to approve it (156 orders, total 1,848,580).
- `claude.png`: a 2026 sales report started as a **task**: it finished building and is `pending_approval`, step `waiting-for-approval`, with its task id.
- `claude-2.png`: "Approve that report." The same task id is now `published`.
- Both were taken against the combined staging Worker (step 20's code), where the Task is backed by the step 13 Workflow. Tasks support in clients is still rolling out, so Claude drove the task through the report tools and the task id.

## Still to do by hand

1. Own D1 id, Neon branch `step-14`, migrations (0013), deploy.
2. Test with the MCP Inspector (`tasks/get`, `tasks/update`, `tasks/cancel`), then in each client; test a 3-year report, a decline, a cancel mid-run, and a task id from another company (refused).

## Reflection

- **What I learned:** I learned that long work can run behind a task id that the client checks, and the job can pause to ask a question (`input_required`). Every task lookup is limited to the caller's company, so another company's id looks the same as one that does not exist.
- **What was hard, and how I got past it:** I could not get the full Tasks spec, so the wire format follows only the overview page. I kept all the wire shapes in `src/task-wire.ts`, so corrections stay in one file, but it is not yet checked against the spec.
- **What I will learn next on my own:** I will compare `src/task-wire.ts` with the full spec and test `tasks/get`, `tasks/update` and `tasks/cancel` in MCP Inspector.
