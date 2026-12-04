-- 0007_staging_row_level_security.sql : close a gap left by step 6.
--
-- The staging tables (the flat table and its 1NF/2NF stages) feed compare_designs
-- and carry org_id, but step 6 forced row-level security only on the sales
-- schema, so they were filtered by the tool's WHERE clause alone. A tenant-aware
-- server cannot rely on that: put them under the same forced policy.

do $$
declare
  t text;
begin
  for t in select unnest(array[
    'staging.flat_sales',
    'staging.order_lines_1nf',
    'staging.orders_2nf',
    'staging.products_2nf',
    'staging.order_lines_2nf'
  ]) loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
    execute format('drop policy if exists tenant_isolation on %s', t);
    execute format(
      'create policy tenant_isolation on %s for all to public using (org_id = current_setting(''app.tenant_id'', true)) with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;

revoke truncate on all tables in schema staging from public;
