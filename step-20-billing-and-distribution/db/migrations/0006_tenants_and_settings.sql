-- 0006_tenants_and_settings.sql : the tenant directory and per-company settings.
--
-- public.tenants says how each company's data is kept apart (shared tables with
-- row-level security, or a dedicated database) and which Hyperdrive binding
-- reaches a dedicated one. A company with no row is a shared-tier company.
--
-- sales.company_settings holds one row per company. Both tables are under the
-- same forced row-level security as every business table, so the connector role
-- can only read or write the row for the company set on the transaction.
--
-- These migrations run on the shared database AND on every dedicated database
-- (npm run db:migrate:all), so both have the same shape.

create table if not exists public.tenants (
  org_id text primary key,
  tier text not null default 'shared' check (tier in ('shared', 'enterprise')),
  -- Name of the Hyperdrive binding in wrangler.jsonc, for example HYPERDRIVE_ACME.
  db_binding text,
  created_at timestamptz not null default now(),
  -- A dedicated company must say where its database is; a shared one must not.
  constraint tenants_binding_matches_tier check (
    (tier = 'enterprise' and db_binding ~ '^HYPERDRIVE_[A-Z0-9_]+$')
    or (tier = 'shared' and db_binding is null)
  )
);

create table if not exists sales.company_settings (
  org_id text primary key,
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer not null default 1 check (fiscal_year_start_month between 1 and 12),
  sales_threshold numeric(14, 2) not null default 0 check (sales_threshold >= 0),
  updated_at timestamptz not null default now(),
  updated_by text
);

do $$
declare
  t text;
begin
  for t in select unnest(array['public.tenants', 'sales.company_settings']) loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('drop policy if exists tenant_isolation on %s', t);
    execute format(
      'create policy tenant_isolation on %s for all to public using (org_id = current_setting(''app.tenant_id'', true)) with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;

-- The connector role: read the directory, read and write settings. It cannot
-- register or re-route a company; that is the owner role's job (db:tenant).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    grant select on public.tenants to stockroom_app;
    grant select, insert, update on sales.company_settings to stockroom_app;
  end if;
end $$;

revoke truncate on public.tenants, sales.company_settings from public;
