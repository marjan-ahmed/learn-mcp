-- 0002: first normal form (1NF).
--
-- Rule: every cell holds ONE value, and every row can be identified by a key.
--
-- What breaks it in staging.flat_sales: product_name, category_name and
-- unit_price in orders 401 to 404, where someone typed several products into one
-- cell and the price is the sum of what they typed. This migration writes the
-- fixed table to staging.sales_1nf: one row per product per order, with the key
-- (order_id, product_name). The flat table is left untouched.
CREATE TABLE staging.sales_1nf (
  order_id       integer       NOT NULL,
  product_name   text          NOT NULL,
  order_date     date          NOT NULL,
  customer_name  text          NOT NULL,
  customer_email text          NOT NULL,
  customer_city  text          NOT NULL,
  category_name  text          NOT NULL,
  unit_price     numeric(10,2) NOT NULL,
  quantity       integer       NOT NULL,
  -- The key the flat table was missing: one line per product per order.
  PRIMARY KEY (order_id, product_name)
);

-- The price and category of each product, read from the ordinary rows (the ones
-- with a single product). If a product had two different prices there, the join
-- below would repeat rows and the primary key would refuse them, so a mistake
-- fails loudly instead of loading wrong data.
WITH catalog AS (
  SELECT DISTINCT product_name, category_name, unit_price
  FROM staging.flat_sales
  WHERE product_name NOT LIKE '%, %'
),
-- Split each product cell at the commas: "A, B" becomes two rows, "A" stays one.
-- The quantity is copied to every piece ("2 of these" means 2 of each).
split AS (
  SELECT f.order_id, f.order_date, f.customer_name, f.customer_email,
         f.customer_city, f.quantity, p AS product_name
  FROM staging.flat_sales f
  CROSS JOIN LATERAL regexp_split_to_table(f.product_name, ',\s*') AS p
)
INSERT INTO staging.sales_1nf
  (order_id, product_name, order_date, customer_name, customer_email,
   customer_city, category_name, unit_price, quantity)
SELECT s.order_id, s.product_name, s.order_date, s.customer_name,
       s.customer_email, s.customer_city, c.category_name, c.unit_price, s.quantity
FROM split s
JOIN catalog c USING (product_name);

-- Safety check: splitting must not create or lose money. The total of
-- price x quantity has to be the same before and after, or this migration fails
-- and nothing from it is kept.
DO $$
DECLARE
  v_flat numeric;
  v_1nf  numeric;
BEGIN
  SELECT sum(unit_price * quantity) INTO v_flat FROM staging.flat_sales;
  SELECT sum(unit_price * quantity) INTO v_1nf  FROM staging.sales_1nf;
  IF v_flat IS DISTINCT FROM v_1nf THEN
    RAISE EXCEPTION '1NF split changed the total: flat % vs 1NF %', v_flat, v_1nf;
  END IF;
END $$;
