-- 0002_first_normal_form.sql : 1NF.
--
-- THE RULE. Every cell holds one value, and there are no repeating groups. A
-- column that holds a list ("Sugar 50kg, Tea 500g") is a repeating group in
-- disguise, and no query can count, price or filter its parts.
--
-- THE FIX. One row per product. The three rows that crammed several products
-- into `product_name` become seven rows, each with its own product and price.
-- Nothing else changes yet: the customer and product details are still repeated
-- on every line, which is what 2NF and 3NF deal with next.

create table if not exists staging.order_lines_1nf (
  line_id bigint generated always as identity primary key,
  -- Where the line came from, so every row can be traced back to the import.
  source_row_id bigint not null references staging.flat_sales (row_id),
  org_id text not null,
  sale_date date not null,
  order_ref text not null,
  customer_name text not null,
  customer_email text not null,
  customer_city text not null,
  product_name text not null,
  category_name text not null,
  category_manager text not null,
  unit_price numeric(10,2) not null,
  quantity integer not null,
  line_total numeric(12,2) not null
);

-- The prices the split rows need. They come from the product catalogue, because
-- the spreadsheet only stored one combined price for the whole cell.
with catalog (name, price) as (
  values
    ('Sugar 50kg', 8900.00),
    ('Tea 500g', 620.00),
    ('Soap 100g', 95.00),
    ('Detergent 1kg', 480.00),
    ('Bleach 500ml', 210.00),
    ('Cooking Oil 5L', 5900.00),
    ('Ghee 1kg', 1650.00)
),
-- Fault 4 rows: split the cell into one row per product.
repeating_rows as (
  select
    flat.row_id,
    flat.org_id,
    flat.sale_date,
    flat.order_ref,
    flat.customer_name,
    flat.customer_email,
    flat.customer_city,
    flat.category_name,
    flat.category_manager,
    trim(part) as product_name
  from staging.flat_sales as flat
  cross join lateral unnest(string_to_array(flat.product_name, ',')) as part
  where flat.product_name like '%,%'
)
insert into staging.order_lines_1nf (
  source_row_id, org_id, sale_date, order_ref,
  customer_name, customer_email, customer_city,
  product_name, category_name, category_manager,
  unit_price, quantity, line_total
)
-- 1. The rows that only held one product pass through unchanged.
select
  flat.row_id, flat.org_id, flat.sale_date, flat.order_ref,
  flat.customer_name, flat.customer_email, flat.customer_city,
  flat.product_name, flat.category_name, flat.category_manager,
  flat.unit_price, flat.quantity, flat.line_total
from staging.flat_sales as flat
where flat.product_name not like '%,%'

union all

-- 2. The repeating groups become one row per product, priced from the catalogue
--    and with quantity 1, because the original cell did not split the quantity.
select
  split.row_id, split.org_id, split.sale_date, split.order_ref,
  split.customer_name, split.customer_email, split.customer_city,
  split.product_name, split.category_name, split.category_manager,
  catalog.price, 1, catalog.price
from repeating_rows as split
join catalog on catalog.name = split.product_name;

-- Two lines of the same product in one order would still be two rows here. A
-- query that wants per-product totals has to group, which is exactly the sign
-- that the table is still one big list rather than a set of related facts.
