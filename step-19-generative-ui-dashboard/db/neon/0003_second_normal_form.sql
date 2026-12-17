-- 0003: second normal form (2NF).
--
-- Rule: when the key has more than one column, every other column must depend
-- on the WHOLE key, not on just one part of it.
--
-- staging.sales_1nf has the key (order_id, product_name). What breaks 2NF there:
--   order_date, customer_name, customer_email, customer_city
--       depend on order_id alone (an order has one date and one customer);
--   category_name and the catalog price
--       depend on product_name alone (Copy Paper is always Paper, 6.20).
-- Only quantity and the price charged on that line need BOTH parts.
--
-- The fix: split by what each column depends on, into three tables, still in
-- staging (a step on the way, not the final design; 0004 builds that).
CREATE TABLE staging.orders_2nf (
  order_id       integer PRIMARY KEY,
  order_date     date    NOT NULL,
  -- Still here in 2NF: these depend on order_id, but only THROUGH the customer.
  -- That is a 3NF problem, fixed in 0004.
  customer_name  text    NOT NULL,
  customer_email text    NOT NULL,
  customer_city  text    NOT NULL
);

CREATE TABLE staging.products_2nf (
  product_name  text          PRIMARY KEY,
  category_name text          NOT NULL,
  -- The catalog price: what the product costs today.
  price         numeric(10,2) NOT NULL
);

CREATE TABLE staging.order_items_2nf (
  order_id     integer       NOT NULL REFERENCES staging.orders_2nf (order_id),
  product_name text          NOT NULL REFERENCES staging.products_2nf (product_name),
  quantity     integer       NOT NULL,
  -- The price charged on this line. Depends on the whole key (this product, in
  -- this order), so it stays here. See "the copy on purpose" in 0004.
  unit_price   numeric(10,2) NOT NULL,
  PRIMARY KEY (order_id, product_name)
);

-- One row per order. If an order had two dates or two customers in the 1NF
-- table, SELECT DISTINCT would give two rows for it and the primary key would
-- refuse the second, so the migration fails instead of hiding the conflict.
INSERT INTO staging.orders_2nf (order_id, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT order_id, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- One row per product, by the same reasoning (a product with two categories or
-- two prices would fail here).
INSERT INTO staging.products_2nf (product_name, category_name, price)
SELECT DISTINCT product_name, category_name, unit_price
FROM staging.sales_1nf;

INSERT INTO staging.order_items_2nf (order_id, product_name, quantity, unit_price)
SELECT order_id, product_name, quantity, unit_price
FROM staging.sales_1nf;

-- Safety check: the order lines and the money must be the same as in 1NF.
DO $$
DECLARE
  v_1nf_rows  bigint;  v_2nf_rows  bigint;
  v_1nf_total numeric; v_2nf_total numeric;
BEGIN
  SELECT count(*), sum(unit_price * quantity) INTO v_1nf_rows, v_1nf_total FROM staging.sales_1nf;
  SELECT count(*), sum(unit_price * quantity) INTO v_2nf_rows, v_2nf_total FROM staging.order_items_2nf;
  IF v_1nf_rows <> v_2nf_rows OR v_1nf_total IS DISTINCT FROM v_2nf_total THEN
    RAISE EXCEPTION '2NF split changed the data: 1NF % lines / % vs 2NF % lines / %',
      v_1nf_rows, v_1nf_total, v_2nf_rows, v_2nf_total;
  END IF;
END $$;
