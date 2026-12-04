-- 0004_third_normal_form.sql : 3NF, and the design the server actually uses.
--
-- THE RULE. No column depends on another non-key column. Each fact is stored
-- once, in the table for the thing it describes.
--
-- WHAT 2NF STILL GOT WRONG.
--   staging.orders_2nf   customer_name, customer_email and customer_city depend
--                        on the customer, not on the order -> a customer with
--                        200 orders has their city written 200 times, and can
--                        disagree with itself (which is how Karachi Foods got
--                        two cities in the first place).
--   staging.products_2nf category_name and category_manager depend on the
--                        category, not on the product -> renaming a category
--                        means editing every product in it.
--
-- So the last three tables split out: customers, categories, products,
--
-- TWO RULES THIS SCHEMA KEEPS
--   1. Every row belongs to a company. `org_id` is in every table AND in every
--      primary and foreign key, so no row can point at another company's row and
--      two companies can use the same ids without colliding.
--   2. `order_items.unit_price` is a copy on purpose. The price the customer paid
--      must not change when the catalogue price changes, so the sale price is
--      stored with the sale and the catalogue keeps only the current price.

create schema if not exists sales;

-- A category is a name and the manager responsible for it. Nothing here depends
-- on anything but the key.
create table if not exists sales.categories (
  org_id text not null,
  category_id text not null,
  name text not null,
  manager text not null,
  primary key (org_id, category_id),
  unique (org_id, name),
  constraint categories_name_not_blank check (length(btrim(name)) > 0)
);

-- A customer is a company's customer: name, email and city, once.
create table if not exists sales.customers (
  org_id text not null,
  customer_id text not null,
  name text not null,
  email text not null,
  city text not null,
  primary key (org_id, customer_id),
  unique (org_id, name),
  unique (org_id, email),
  constraint customers_email_has_at check (position('@' in email) > 1)
);

-- A product points at its category by id, so the category's manager is stored
-- once, in sales.categories.
create table if not exists sales.products (
  org_id text not null,
  product_id text not null,
  name text not null,
  category_id text not null,
  list_price numeric(10,2) not null,
  primary key (org_id, product_id),
  unique (org_id, name),
  constraint products_price_not_negative check (list_price >= 0),
  foreign key (org_id, category_id) references sales.categories (org_id, category_id)
);

-- An order points at its customer by id. The customer's city is no longer copied
-- onto the order, so it cannot disagree with itself.
create table if not exists sales.orders (
  org_id text not null,
  order_id text not null,
  customer_id text not null,
  ordered_on date not null,
  primary key (org_id, order_id),
  foreign key (org_id, customer_id) references sales.customers (org_id, customer_id)
);

-- One line of one order: quantity and the price paid. The unit price is the
-- deliberate copy; everything else about the product is one join away.
create table if not exists sales.order_items (
  org_id text not null,
  order_id text not null,
  product_id text not null,
  quantity integer not null,
  unit_price numeric(10,2) not null,
  primary key (org_id, order_id, product_id),
  constraint order_items_quantity_positive check (quantity > 0),
  constraint order_items_price_not_negative check (unit_price >= 0),
  foreign key (org_id, order_id) references sales.orders (org_id, order_id) on delete cascade,
  foreign key (org_id, product_id) references sales.products (org_id, product_id)
);

-- ---------------------------------------------------------------------------
-- Move the data, one table at a time, in dependency order.
-- ---------------------------------------------------------------------------

-- Ids are built from the names so they are readable and stable: a customer's id
-- says who it is. Real systems often use uuids; either way the id, not the name,
-- is the key.
insert into sales.categories (org_id, category_id, name, manager)
select distinct on (org_id, category_name)
  org_id,
  'cat-' || btrim(regexp_replace(lower(category_name), '[^a-z0-9]+', '-', 'g'), '-'),
  category_name,
  category_manager
from staging.products_2nf
order by org_id, category_name
on conflict do nothing;

insert into sales.customers (org_id, customer_id, name, email, city)
select distinct on (org_id, customer_name)
  org_id,
  'cus-' || btrim(regexp_replace(lower(customer_name), '[^a-z0-9]+', '-', 'g'), '-'),
  customer_name,
  customer_email,
  customer_city
from staging.orders_2nf
order by org_id, customer_name
on conflict do nothing;

insert into sales.products (org_id, product_id, name, category_id, list_price)
select
  product.org_id,
  'prd-' || btrim(regexp_replace(lower(product.product_name), '[^a-z0-9]+', '-', 'g'), '-'),
  product.product_name,
  category.category_id,
  product.list_price
from staging.products_2nf as product
join sales.categories as category
  on category.org_id = product.org_id
 and category.name = product.category_name
on conflict do nothing;

insert into sales.orders (org_id, order_id, customer_id, ordered_on)
select
  orders.org_id,
  orders.order_ref,
  customer.customer_id,
  orders.sale_date
from staging.orders_2nf as orders
join sales.customers as customer
  on customer.org_id = orders.org_id
 and customer.name = orders.customer_name
on conflict do nothing;

insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price)
select
  line.org_id,
  line.order_ref,
  product.product_id,
  sum(line.quantity),
  -- The price the line recorded. If one order listed the same product twice at
  -- two prices, the first line wins, which keeps the migration deterministic.
  (array_agg(line.unit_price order by line.line_id))[1]
from staging.order_lines_1nf as line
join sales.products as product
  on product.org_id = line.org_id
 and product.name = line.product_name
join sales.orders as orders
  on orders.org_id = line.org_id
 and orders.order_id = line.order_ref
group by line.org_id, line.order_ref, product.product_id
on conflict do nothing;

-- The old price is still readable where it matters (order_items), and the new
-- one lives once (products.list_price). That is the copy on purpose working.
