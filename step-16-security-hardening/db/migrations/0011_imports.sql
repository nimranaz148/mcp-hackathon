-- 0011_imports.sql : bulk order imports, tracked in Neon.
--
-- `imports` is one row per import (who started it, how many rows, how it is going).
-- `import_rows` records the outcome of each CSV row, keyed by import and row number.
-- That key is what makes the queue consumer idempotent: a message delivered twice
-- finds its rows already recorded and writes nothing new, and the counters are
-- recounted from these rows rather than incremented.
--
-- Both tables are under the same forced row-level security as every business table.
-- Run it on every tenant database (npm run db:migrate:all).

create table if not exists sales.imports (
  org_id text not null,
  import_id text not null,
  user_id text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'refused')),
  total_rows integer not null check (total_rows >= 0),
  rows_done integer not null default 0,
  rows_failed integer not null default 0,
  refused_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, import_id)
);

create table if not exists sales.import_rows (
  org_id text not null,
  import_id text not null,
  row_number integer not null check (row_number > 0),
  status text not null check (status in ('ok', 'failed')),
  order_id text,
  error text,
  primary key (org_id, import_id, row_number),
  foreign key (org_id, import_id) references sales.imports (org_id, import_id) on delete cascade
);

do $$
declare
  t text;
begin
  for t in select unnest(array['imports', 'import_rows']) loop
    execute format('alter table sales.%I enable row level security', t);
    execute format('alter table sales.%I force row level security', t);
    execute format('drop policy if exists tenant_isolation on sales.%I', t);
    execute format(
      'create policy tenant_isolation on sales.%I for all to public using (org_id = current_setting(''app.tenant_id'', true)) with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'stockroom_app') then
    grant select, insert, update on sales.imports, sales.import_rows to stockroom_app;
  end if;
end $$;

revoke truncate on sales.imports, sales.import_rows from public;