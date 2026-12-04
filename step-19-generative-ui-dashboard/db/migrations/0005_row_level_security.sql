-- 0005_row_level_security.sql : row-level security on every business table.
--
-- The database, not the application, enforces that a request sees only its own
-- company's rows. ENABLE + FORCE so even the table owner is filtered. Policies
-- use current_setting('app.tenant_id', true), which returns NULL when unset, so
-- a query with no company sees nothing (fail closed).

-- Helper: nothing special, the setting is read per statement.

do $$
declare
  t text;
begin
  for t in select unnest(array['categories','customers','products','orders','order_items']) loop
    execute format('alter table sales.%I enable row level security', t);
    execute format('alter table sales.%I force row level security', t);
  end loop;
end $$;

-- Policies: one per table, for the connector role. USING hides other companies'
-- rows from reads/updates/deletes; WITH CHECK refuses writes for another company.
do $$
declare
  t text;
begin
  for t in select unnest(array['categories','customers','products','orders','order_items']) loop
    execute format(
      'drop policy if exists %I on sales.%I',
      t || '_tenant', t
    );
    execute format(
      'create policy %I on sales.%I for all to public using (org_id = current_setting(''app.tenant_id'', true)) with check (org_id = current_setting(''app.tenant_id'', true))',
      t || '_tenant', t
    );
  end loop;
end $$;

-- Close the gaps from lesson 19.10:
--   * neither role may TRUNCATE (RLS does not apply to TRUNCATE).
revoke truncate on all tables in schema sales from public;

--   * views the connector reads must be security_invoker; materialized views are
--     not protected by RLS, so do not expose any. (No views are created here.)

--   * no SECURITY DEFINER functions reachable by the connector. (None created.)

-- Note: the company is set per transaction with
--   select set_config('app.tenant_id', $1, true);
-- via the forTenant helper in src/db.ts. Hyperdrive query caching must stay OFF
-- for this database, because a cached plan that ignores app.tenant_id could hand
-- one company another's rows.
