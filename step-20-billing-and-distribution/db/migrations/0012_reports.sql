-- 0012_reports.sql : saved sales reports, produced by the generate-sales-report Workflow.
--
-- One row per run. `stage` is the step the Workflow is on (updated by the Workflow
-- itself), so get_report_status can say where a run is without asking the engine.
-- `status` is the run's outcome. Under the same forced row-level security as every
-- business table; run it on every tenant database (npm run db:migrate:all).

create table if not exists sales.reports (
  org_id text not null,
  report_id text not null,
  user_id text not null,
  year integer not null check (year between 2000 and 2100),
  stage text not null default 'starting',
  status text not null default 'running'
    check (status in ('running', 'pending_approval', 'published', 'refused', 'expired', 'failed')),
  reason text,
  body jsonb,
  approved_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, report_id)
);

alter table sales.reports enable row level security;
alter table sales.reports force row level security;
drop policy if exists tenant_isolation on sales.reports;
create policy tenant_isolation on sales.reports for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    grant select, insert, update on sales.reports to stockroom_app;
  end if;
end $$;

revoke truncate on sales.reports from public;