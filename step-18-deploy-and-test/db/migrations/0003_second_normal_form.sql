-- 0003_second_normal_form.sql : 2NF.
--
-- THE RULE. A table with a composite key must have every other column depend on
-- the WHOLE key. If a column depends on only part of the key, it belongs in a
-- table of its own.
--
-- THE PROBLEM IN 1NF. Think of staging.order_lines_1nf as keyed by
-- (org_id, order_ref, product_name): one line of one order. Read its columns
-- against that key:
--
--   quantity        depends on the whole key  -> stays
--   line_total      is quantity * unit_price  -> derived, so we stop storing it
--   sale_date       depends on order_ref only -> partial dependency
--   customer_name   depends on order_ref only -> partial dependency
--   customer_email  depends on order_ref only -> partial dependency
--   customer_city   depends on order_ref only -> partial dependency
--   category_name   depends on product_name only -> partial dependency
--   category_manager depends on product_name only -> partial dependency
--   unit_price      depends on product_name only -> partial dependency
--
-- So one table becomes three, each keyed by exactly what its columns describe.

-- 1. What an order is. One row per order, so the customer's city is written once
--    per order instead of once per line. It is still written once per ORDER,
--    which is what 3NF removes next.
create table if not exists staging.orders_2nf (
  org_id text not null,
  order_ref text not null,
  sale_date date not null,
  customer_name text not null,
  customer_email text not null,
  customer_city text not null,
  primary key (org_id, order_ref)
);

-- Which city wins for Karachi Foods, whose rows disagree? The earliest order,
-- because that is when the customer was first recorded. Picking a rule is the
-- point: a normalised design has exactly one place to put the answer, so it has
-- to be decided once, and every query afterwards agrees.
insert into staging.orders_2nf (org_id, order_ref, sale_date, customer_name, customer_email, customer_city)
select distinct on (org_id, order_ref)
  org_id, order_ref, sale_date, customer_name, customer_email, customer_city
from staging.order_lines_1nf
order by org_id, order_ref, sale_date asc, line_id asc
on conflict do nothing;

-- 2. What a product is. One row per product, so the category and the price are
--    written once instead of on every line that sold it.
create table if not exists staging.products_2nf (
  org_id text not null,
  product_name text not null,
  category_name text not null,
  category_manager text not null,
  list_price numeric(10,2) not null,
  primary key (org_id, product_name)
);

-- Same rule for the two products whose rows disagree: the earliest sale decides
-- the category and the current list price.
insert into staging.products_2nf (org_id, product_name, category_name, category_manager, list_price)
select distinct on (org_id, product_name)
  org_id, product_name, category_name, category_manager, unit_price
from staging.order_lines_1nf
order by org_id, product_name, sale_date asc, line_id asc
on conflict do nothing;

-- 3. What was sold, and nothing else. These are the columns that need both parts
--    of the key to make sense.
create table if not exists staging.order_lines_2nf (
  org_id text not null,
  order_ref text not null,
  product_name text not null,
  quantity integer not null,
  primary key (org_id, order_ref, product_name),
  foreign key (org_id, order_ref) references staging.orders_2nf (org_id, order_ref),
  foreign key (org_id, product_name) references staging.products_2nf (org_id, product_name)
);

-- group by, because two lines of the same product in one order are one fact:
-- "this order contains this quantity of this product".
insert into staging.order_lines_2nf (org_id, order_ref, product_name, quantity)
select org_id, order_ref, product_name, sum(quantity)
from staging.order_lines_1nf
group by org_id, order_ref, product_name
on conflict do nothing;
