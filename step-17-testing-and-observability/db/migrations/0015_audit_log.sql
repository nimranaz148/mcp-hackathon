-- 0015_audit_log.sql : who called which tool, when, and how it ended.
--
-- One row per tool call. It records the company, the user, the tool name, the
-- outcome (ok, error or denied) and how long it took. It NEVER records arguments or
-- results: those can hold personal data or, in a mistake, a secret.
--
-- Insert-only for the connector role (it can add rows but not change or delete them),
-- readable by that company's admins through list_audit_log, under the same forced
-- row-level security as every business table. Run on every tenant database.

create table if not exists sales.audit_log (
  org_id text not null,
  id bigint generated always as identity,
  user_id text not null,
  tool text not null,
  outcome text not null check (outcome in ('ok', 'error', 'denied')),
  duration_ms integer not null check (duration_ms >= 0),
  at timestamptz not null default now(),
  primary key (org_id, id)
);

alter table sales.audit_log enable row level security;
alter table sales.audit_log force row level security;
drop policy if exists tenant_isolation on sales.audit_log;
create policy tenant_isolation on sales.audit_log for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    grant select, insert on sales.audit_log to stockroom_app;
  end if;
end $$;

revoke truncate on sales.audit_log from public;