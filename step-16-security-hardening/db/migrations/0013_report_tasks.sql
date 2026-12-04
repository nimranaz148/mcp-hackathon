-- 0013_report_tasks.sql : what a report needs to be an MCP task.
--
--  * two more statuses: input_required (waiting for the user to confirm a large
--    report) and cancelled (the task was cancelled, so the Workflow was terminated);
--  * input_prompt: the question shown to the user while input_required.
--
-- Run on every tenant database (npm run db:migrate:all).

alter table sales.reports drop constraint if exists reports_status_check;
alter table sales.reports add constraint reports_status_check
  check (status in ('running', 'input_required', 'pending_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

alter table sales.reports add column if not exists years integer not null default 1 check (years between 1 and 5);
alter table sales.reports add column if not exists input_prompt text;