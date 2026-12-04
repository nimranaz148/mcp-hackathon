-- 0001_flat_sales.sql : the messy spreadsheet, exactly as the client sent it.
--
-- One row per order line, and every row repeats the facts that belong to the
-- customer (name, email, city) and to the product (name, category, the
-- category's manager, price). That repetition is the whole problem this step
-- solves: the same fact stored many times can be changed in one place only.
--
-- `staging` is where raw imports live. Nothing reads it in production; it stays
-- so the read-only tools can show what the flat design does wrong.

create schema if not exists staging;

create table if not exists staging.flat_sales (
  row_id bigint generated always as identity primary key,
  -- Which company the import belongs to. The spreadsheet itself had no such
  -- column; the import job stamped it on.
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

-- A year of sales, generated from twelve customers and a twenty-product
-- catalogue so the file stays readable. Each customer orders once a month, and
-- an order has one to three lines, so the same customer and product details are
-- written hundreds of times.
insert into staging.flat_sales (
  org_id, sale_date, order_ref,
  customer_name, customer_email, customer_city,
  product_name, category_name, category_manager,
  unit_price, quantity, line_total
)
with customer (c_idx, name, email, city) as (
  values
    (1, 'Karachi Foods', 'ops@karachifoods.pk', 'Karachi'),
    (2, 'Zam Zam Traders', 'accounts@zamzam.pk', 'Multan'),
    (3, 'Sindh Sweets', 'hello@sindhsweets.pk', 'Hyderabad'),
    (4, 'Punjab Hardware', 'info@punjabhardware.pk', 'Lahore'),
    (5, 'Chenab Store', 'orders@chenabstore.pk', 'Faisalabad'),
    (6, 'Quetta Bazaar', 'sales@quettabazaar.pk', 'Quetta'),
    (7, 'Islamabad Grocers', 'buy@isbgrocers.pk', 'Islamabad'),
    (8, 'Peshawar Mart', 'hello@peshawarmart.pk', 'Peshawar'),
    (9, 'Sialkot Supplies', 'info@sialkotsupplies.pk', 'Sialkot'),
    (10, 'Hyderabad Wholesale', 'orders@hydwholesale.pk', 'Hyderabad'),
    (11, 'Sukkur Traders', 'info@sukkurtraders.pk', 'Sukkur'),
    (12, 'Bahawalpur Bazar', 'sales@bwp-bazar.pk', 'Bahawalpur')
),
product (p_idx, name, category, manager, price) as (
  values
    (1, 'Basmati Rice 25kg', 'Grains', 'Ayesha Malik', 6200.00),
    (2, 'Basmati Rice 5kg', 'Grains', 'Ayesha Malik', 1450.00),
    (3, 'Whole Wheat Flour 20kg', 'Grains', 'Ayesha Malik', 2250.00),
    (4, 'Sugar 50kg', 'Grocery', 'Bilal Ahmed', 8900.00),
    (5, 'Sugar 5kg', 'Grocery', 'Bilal Ahmed', 980.00),
    (6, 'Tea 500g', 'Grocery', 'Bilal Ahmed', 620.00),
    (7, 'Cooking Oil 5L', 'Grocery', 'Bilal Ahmed', 5900.00),
    (8, 'Ghee 1kg', 'Grocery', 'Bilal Ahmed', 1650.00),
    (9, 'Lentils 5kg', 'Grocery', 'Bilal Ahmed', 1850.00),
    (10, 'Soap 100g', 'Household', 'Nadia Raza', 95.00),
    (11, 'Detergent 1kg', 'Household', 'Nadia Raza', 480.00),
    (12, 'Bleach 500ml', 'Household', 'Nadia Raza', 210.00),
    (13, 'Dishwash Liquid 750ml', 'Household', 'Nadia Raza', 390.00),
    (14, 'Mineral Water 1.5L 12-pack', 'Beverages', 'Omar Sheikh', 720.00),
    (15, 'Cola 1.5L 6-pack', 'Beverages', 'Omar Sheikh', 660.00),
    (16, 'Juice 1L 12-pack', 'Beverages', 'Omar Sheikh', 1560.00),
    (17, 'Milk 1L 12-pack', 'Dairy', 'Hina Qureshi', 2880.00),
    (18, 'Butter 200g', 'Dairy', 'Hina Qureshi', 520.00),
    (19, 'Cheese 400g', 'Dairy', 'Hina Qureshi', 1180.00),
    (20, 'Yogurt 1kg', 'Dairy', 'Hina Qureshi', 240.00)
),
month (m) as (
  select generate_series(0, 11)
),
line (line_no) as (
  select generate_series(0, 2)
)
select
  'demo-company',
  (date '2026-01-01' + (month.m * interval '1 month'))::date + (customer.c_idx % 20),
  'SO-' || to_char(date '2026-01-01' + (month.m * interval '1 month'), 'YYYYMM')
    || '-' || lpad(customer.c_idx::text, 3, '0'),
  customer.name,
  customer.email,
  customer.city,
  product.name,
  product.category,
  product.manager,
  product.price,
  quantity.q,
  round(product.price * quantity.q, 2)
from customer
cross join month
cross join line
join product on product.p_idx = ((customer.c_idx * 3 + month.m + line.line_no) % 20) + 1
cross join lateral (select 1 + ((customer.c_idx + month.m + line.line_no) % 5) as q) as quantity
-- Not every customer orders every month: 0, 1, 2 or 3 lines depends on the month.
where line.line_no <= (customer.c_idx + month.m) % 3;

-- ---------------------------------------------------------------------------
-- Four faults, planted on purpose, so the normal forms have something to fix.
-- Each is the kind of thing a real export contains.
-- ---------------------------------------------------------------------------

-- Fault 1: one customer, two cities. Karachi Foods rows from September on say
-- Lahore. Nothing says which is true, and the flat table has no way to find out:
-- both facts live in the same place, repeated.
update staging.flat_sales
set customer_city = 'Lahore'
where org_id = 'demo-company'
  and customer_name = 'Karachi Foods'
  and sale_date >= date '2026-09-01';

-- Fault 2: one product, two categories. Basmati Rice 25kg is filed under
-- 'Grains' until July and 'Pantry' after it. A category rename done halfway,
-- in a design where the category is copied onto every line.
update staging.flat_sales
set category_name = 'Pantry'
where org_id = 'demo-company'
  and product_name = 'Basmati Rice 25kg'
  and sale_date >= date '2026-07-01';

-- Fault 3: one product, two prices, and no column that explains why. The price
-- history was lost the moment the cell was overwritten.
update staging.flat_sales
set unit_price = 5900.00,
    line_total = round(5900.00 * quantity, 2)
where org_id = 'demo-company'
  and product_name = 'Basmati Rice 25kg'
  and sale_date < date '2026-04-01';

-- Fault 4: repeating groups in a single cell, which breaks first normal form.
-- Several products are crammed into product_name, and one price covers the lot.
-- No query can ever say how much tea was sold.
insert into staging.flat_sales (
  org_id, sale_date, order_ref,
  customer_name, customer_email, customer_city,
  product_name, category_name, category_manager,
  unit_price, quantity, line_total
)
values
  ('demo-company', date '2026-05-18', 'SO-202605-901',
   'Zam Zam Traders', 'accounts@zamzam.pk', 'Multan',
   'Sugar 50kg, Tea 500g', 'Grocery', 'Bilal Ahmed',
   9520.00, 1, 9520.00),
  ('demo-company', date '2026-06-02', 'SO-202606-902',
   'Sindh Sweets', 'hello@sindhsweets.pk', 'Hyderabad',
   'Soap 100g, Detergent 1kg, Bleach 500ml', 'Household', 'Nadia Raza',
   785.00, 1, 785.00),
  ('demo-company', date '2026-07-11', 'SO-202607-903',
   'Punjab Hardware', 'info@punjabhardware.pk', 'Lahore',
   'Cooking Oil 5L, Ghee 1kg', 'Grocery', 'Bilal Ahmed',
   7550.00, 1, 7550.00);
