-- 0001: the flat sales spreadsheet, loaded as-is into a "staging" schema.
--
-- This is the messy starting point on purpose: one row per order line, with the
-- customer's name, email and city and the product's name, category and price
-- repeated on every row. Later migrations split it into proper tables
-- (1NF, 2NF, 3NF). The data is generated from md5 hashes of the order number,
-- not random(), so every database that runs this file gets exactly the same rows.
CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  -- The spreadsheet's own row number. It means nothing to the business.
  sheet_row      integer       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id       integer       NOT NULL,
  order_date     date          NOT NULL,
  customer_name  text          NOT NULL,
  customer_email text          NOT NULL,
  customer_city  text          NOT NULL,
  product_name   text          NOT NULL,
  category_name  text          NOT NULL,
  unit_price     numeric(10,2) NOT NULL,
  quantity       integer       NOT NULL
);

-- A year of sales (2025-12-01 to 2026-11-30): 400 orders of 1 to 3 lines each
-- from 12 customers and 10 products.
WITH customers (n, name, email, city) AS (VALUES
  (1,  'Amna Traders',         'orders@amnatraders.example',    'Lahore'),
  (2,  'Bilal Stationers',     'hello@bilalstationers.example', 'Karachi'),
  (3,  'Cedar Office Supplies','buy@cedaroffice.example',       'Islamabad'),
  (4,  'Dawn Bookshop',        'shop@dawnbooks.example',        'Karachi'),
  (5,  'Eastside Cafe',        'manager@eastsidecafe.example',  'Lahore'),
  (6,  'Faisal Hardware',      'sales@faisalhardware.example',  'Faisalabad'),
  (7,  'Gulberg Gifts',        'team@gulberggifts.example',     'Lahore'),
  (8,  'Hira Pharmacy',        'accounts@hirapharmacy.example', 'Multan'),
  (9,  'Indus Electronics',    'info@indus-electronics.example','Karachi'),
  (10, 'Jhelum Mart',          'mart@jhelummart.example',       'Jhelum'),
  (11, 'Kohsar Boutique',      'hi@kohsarboutique.example',     'Islamabad'),
  (12, 'Liberty Salon',        'book@libertysalon.example',     'Lahore')
),
products (n, name, category, price) AS (VALUES
  (1,  'Ballpoint Pens (box of 50)',       'Stationery', 12.50),
  (2,  'A5 Notebook (pack of 10)',         'Stationery', 18.00),
  (3,  'Heavy Duty Stapler',               'Stationery',  9.75),
  (4,  'Copy Paper A4 (ream)',             'Paper',       6.20),
  (5,  'Thermal Receipt Rolls (box of 20)','Paper',      14.40),
  (6,  'Shipping Labels (500)',            'Paper',      11.00),
  (7,  'USB Barcode Scanner',              'Electronics',48.00),
  (8,  'Label Printer',                    'Electronics',129.00),
  (9,  'Cash Drawer',                      'Electronics',85.50),
  (10, 'Packing Tape (6 rolls)',           'Packaging',   7.80)
)
INSERT INTO staging.flat_sales
  (order_id, order_date, customer_name, customer_email, customer_city,
   product_name, category_name, unit_price, quantity)
SELECT g,
       DATE '2025-12-01' + ((g - 1) * 365 / 400),
       c.name, c.email, c.city,
       p.name, p.category, p.price,
       l.quantity
FROM generate_series(1, 400) AS g
CROSS JOIN LATERAL generate_series(1, 1 + g % 3) AS k
-- md5 of the order number gives fixed, well-mixed numbers (the same on every run,
-- unlike random()). Customer and quantity use different salts. The product starts
-- at one hash value and steps by 1 to 4 for each further line, so the lines of one
-- order are never the same product.
CROSS JOIN LATERAL (SELECT
  1 + (('x' || substr(md5('c' || g), 1, 8))::bit(32)::bigint) % 12 AS customer_n,
  1 + ((('x' || substr(md5('p' || g), 1, 8))::bit(32)::bigint) % 10
       + (k - 1) * (1 + (('x' || substr(md5('s' || g), 1, 8))::bit(32)::bigint) % 4)) % 10 AS product_n,
  1 + (('x' || substr(md5('q' || g || '-' || k), 1, 8))::bit(32)::bigint) % 8 AS quantity
) AS l
JOIN customers c ON c.n = l.customer_n
JOIN products  p ON p.n = l.product_n
ORDER BY g, k;

-- Real spreadsheets are messier. In these rows someone typed several products
-- into one cell (so the cell is not one value, which breaks 1NF), and the price is
-- the sum of what they typed. Order 405 is the only order of a customer who
-- exists nowhere else (used to show the delete anomaly).
INSERT INTO staging.flat_sales
  (order_id, order_date, customer_name, customer_email, customer_city,
   product_name, category_name, unit_price, quantity)
VALUES
  (401, DATE '2026-02-14', 'Amna Traders',          'orders@amnatraders.example',     'Lahore',
   'Ballpoint Pens (box of 50), A5 Notebook (pack of 10)', 'Stationery', 30.50, 1),
  (402, DATE '2026-05-03', 'Cedar Office Supplies', 'buy@cedaroffice.example',        'Islamabad',
   'Copy Paper A4 (ream), Packing Tape (6 rolls)', 'Paper, Packaging', 14.00, 2),
  (403, DATE '2026-08-21', 'Indus Electronics',     'info@indus-electronics.example', 'Karachi',
   'USB Barcode Scanner, Cash Drawer, Shipping Labels (500)', 'Electronics, Paper', 144.50, 1),
  (404, DATE '2026-10-09', 'Hira Pharmacy',         'accounts@hirapharmacy.example',  'Multan',
   'Thermal Receipt Rolls (box of 20), Packing Tape (6 rolls)', 'Paper, Packaging', 22.20, 3),
  (405, DATE '2026-03-30', 'Zara Bakers',           'zara@zarabakers.example',        'Karachi',
   'Packing Tape (6 rolls)', 'Packaging', 7.80, 4);
