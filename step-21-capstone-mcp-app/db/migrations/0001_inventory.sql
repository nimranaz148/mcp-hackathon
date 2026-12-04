-- 0001_inventory.sql : Stockroom Inventory's data, in third normal form, under forced
-- row-level security from the start.
--
-- 3NF in one paragraph: every fact is stored once, in the table whose key it depends on.
-- A product's category name lives in categories, not repeated on every product; a
-- supplier's lead time lives on the supplier; and a product's STOCK LEVEL is not stored
-- at all: it is the sum of its stock_movements, so it can never disagree with them
-- (no update anomaly). A PO line copies the unit cost at order time on purpose, because
-- what we agreed to pay must not change when the catalogue price does.
--
-- Every key starts with org_id. Every table carries org_id, and the policy on each is
-- USING + WITH CHECK on current_setting('app.tenant_id', true), so a query with no company
-- set sees nothing. Run on the database(s) of this product (npm run db:migrate).

create schema if not exists inventory;

create table if not exists inventory.categories (
  org_id text not null,
  category_id text not null,
  name text not null,
  primary key (org_id, category_id)
);

create table if not exists inventory.suppliers (
  org_id text not null,
  supplier_id text not null,
  name text not null,
  email text not null,
  lead_time_days integer not null check (lead_time_days between 0 and 365),
  -- Free text written by staff. It is DATA: tool results mark it as untrusted.
  notes text not null default '' check (char_length(notes) <= 500),
  primary key (org_id, supplier_id)
);

create table if not exists inventory.products (
  org_id text not null,
  product_id text not null,
  sku text not null,
  name text not null,
  category_id text not null,
  supplier_id text not null,
  unit_cost numeric(10, 2) not null check (unit_cost >= 0),
  reorder_point integer not null check (reorder_point >= 0),
  reorder_qty integer not null check (reorder_qty > 0),
  primary key (org_id, product_id),
  unique (org_id, sku),
  foreign key (org_id, category_id) references inventory.categories (org_id, category_id),
  foreign key (org_id, supplier_id) references inventory.suppliers (org_id, supplier_id)
);

create table if not exists inventory.stock_movements (
  org_id text not null,
  movement_id bigint generated always as identity,
  product_id text not null,
  delta integer not null check (delta <> 0),
  reason text not null check (reason in ('receipt', 'sale', 'adjustment', 'count')),
  note text not null default '' check (char_length(note) <= 300),
  user_id text not null,
  at timestamptz not null default now(),
  primary key (org_id, movement_id),
  foreign key (org_id, product_id) references inventory.products (org_id, product_id)
);
create index if not exists stock_movements_product on inventory.stock_movements (org_id, product_id);

create table if not exists inventory.purchase_orders (
  org_id text not null,
  po_id text not null,
  supplier_id text not null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'received', 'cancelled')),
  note text not null default '' check (char_length(note) <= 300),
  created_by text not null,
  approved_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, po_id),
  foreign key (org_id, supplier_id) references inventory.suppliers (org_id, supplier_id)
);

create table if not exists inventory.po_lines (
  org_id text not null,
  po_id text not null,
  product_id text not null,
  quantity integer not null check (quantity > 0),
  unit_cost numeric(10, 2) not null check (unit_cost >= 0),
  primary key (org_id, po_id, product_id),
  foreign key (org_id, po_id) references inventory.purchase_orders (org_id, po_id) on delete cascade,
  foreign key (org_id, product_id) references inventory.products (org_id, product_id)
);

-- The extras: the playbook (Skills) and the audit log (security).
create table if not exists inventory.company_playbook (
  org_id text primary key,
  reorder_rules text not null default '' check (char_length(reorder_rules) <= 600),
  supplier_terms text not null default '' check (char_length(supplier_terms) <= 1200),
  approvers text not null default '' check (char_length(approvers) <= 800),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists inventory.audit_log (
  org_id text not null,
  id bigint generated always as identity,
  user_id text not null,
  tool text not null,
  outcome text not null check (outcome in ('ok', 'error', 'denied')),
  duration_ms integer not null check (duration_ms >= 0),
  at timestamptz not null default now(),
  primary key (org_id, id)
);

do $$
declare
  t text;
begin
  for t in select unnest(array[
    'categories', 'suppliers', 'products', 'stock_movements', 'purchase_orders', 'po_lines', 'company_playbook', 'audit_log'
  ]) loop
    execute format('alter table inventory.%I enable row level security', t);
    execute format('alter table inventory.%I force row level security', t);
    execute format('drop policy if exists tenant_isolation on inventory.%I', t);
    execute format(
      'create policy tenant_isolation on inventory.%I for all to public using (org_id = current_setting(''app.tenant_id'', true)) with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;

-- A connector role with no BYPASSRLS and no schema rights: the Worker connects as this one.
-- (Create the role itself once, by hand: see NOTES.md.) The audit log is insert-only.
do $$
declare
  r text;
begin
  -- The connector role(s) the Worker may connect as: no BYPASSRLS, no schema rights.
  -- `inventory_app` is the role this product wants; `stockroom_app` is the connector role
  -- already created for the bootcamp's earlier steps, so a shared database works too.
  foreach r in array array['inventory_app', 'stockroom_app'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('grant usage on schema inventory to %I', r);
      execute format('grant select, insert, update, delete on inventory.categories, inventory.suppliers, inventory.products, inventory.purchase_orders, inventory.po_lines to %I', r);
      execute format('grant select, insert on inventory.stock_movements, inventory.audit_log to %I', r);
      execute format('grant select, insert, update on inventory.company_playbook to %I', r);
      execute format('grant usage, select on all sequences in schema inventory to %I', r);
    end if;
  end loop;
end $$;
revoke truncate on all tables in schema inventory from public;