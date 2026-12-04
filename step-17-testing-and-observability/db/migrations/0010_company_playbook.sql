-- 0010_company_playbook.sql : each company's own sales playbook, stored as plain data.
--
-- The server renders these three fields into a per-company skill. They are DATA,
-- written by a company admin: the skill quotes them under a clear heading and never
-- presents them to the model as instructions. `version` goes up on every change,
-- and the rendered text changes with it, so a client re-asks for approval.
--
-- Same forced row-level security as every other business table; run it on every
-- tenant database (npm run db:migrate:all).

create table if not exists sales.company_playbook (
  org_id text primary key,
  sales_targets text not null default '' check (char_length(sales_targets) <= 600),
  product_terms text not null default '' check (char_length(product_terms) <= 1200),
  sign_off_steps text not null default '' check (char_length(sign_off_steps) <= 800),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text
);

alter table sales.company_playbook enable row level security;
alter table sales.company_playbook force row level security;
drop policy if exists tenant_isolation on sales.company_playbook;
create policy tenant_isolation on sales.company_playbook for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    grant select, insert, update on sales.company_playbook to stockroom_app;
  end if;
end $$;

revoke truncate on sales.company_playbook from public;