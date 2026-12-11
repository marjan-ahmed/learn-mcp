-- 0004: third normal form (3NF): the real tables the server reads.
--
-- Rule: every column depends on the key, the whole key, and nothing but the key.
-- If column B is decided by column A and A is not the key, B is a fact about A
-- and belongs in A's own table (a "transitive dependency").
--
-- What breaks 3NF after 0003:
--   staging.orders_2nf: customer_name and customer_city are decided by the
--     customer (customer_email), not by the order. Amna Traders is in Lahore on
--     every one of their orders. This is the update and delete anomaly from
--     prompt 4: the city is copied onto every order, and deleting a customer's
--     only order loses the customer.
--   staging.products_2nf: category_name is a fact about the category. Giving
--     categories their own rows means each is spelled once and can exist, and be
--     described later, without depending on any product.
--
-- The fix: customers and categories get their own tables, and orders and
-- products point at them with foreign keys.
--
-- Every table is owned by a company (org_id, the company from step 4's token)
-- and the company is part of EVERY key (book lesson 19.7):
--   * primary keys are (org_id, <id>), so each company numbers its own rows;
--   * foreign keys are (org_id, <id>) too, so a row can only point at a row of
--     the SAME company: an order of company A that names a customer of company B
--     is refused by Postgres itself, whatever the code does.
-- org_id is the Better Auth organization id. It lives in D1, a different
-- database, so Postgres can't check it with a foreign key; the server always
-- takes it from the verified token (getCaller), never from tool input.
--
-- IDs are plain integers chosen when the data is loaded. Step 5's tools only
-- read; when a step adds tools that create rows, it can add generated IDs.

CREATE TABLE customers (
  org_id      text    NOT NULL,
  customer_id integer NOT NULL,
  name        text    NOT NULL CHECK (btrim(name) <> ''),
  email       text    NOT NULL CHECK (email LIKE '_%@_%'),
  city        text    NOT NULL CHECK (btrim(city) <> ''),
  PRIMARY KEY (org_id, customer_id),
  -- One customer per email within a company (another company may have the same
  -- customer: their data is theirs).
  UNIQUE (org_id, email)
);

CREATE TABLE categories (
  org_id      text    NOT NULL,
  category_id integer NOT NULL,
  name        text    NOT NULL CHECK (btrim(name) <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id      text          NOT NULL,
  product_id  integer       NOT NULL,
  category_id integer       NOT NULL,
  name        text          NOT NULL CHECK (btrim(name) <> ''),
  -- The catalog price: what the product costs TODAY.
  price       numeric(10,2) NOT NULL CHECK (price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id      text    NOT NULL,
  -- The order number from the client's own records (their invoice number).
  order_id    integer NOT NULL CHECK (order_id > 0),
  customer_id integer NOT NULL,
  order_date  date    NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text          NOT NULL,
  order_id   integer       NOT NULL,
  product_id integer       NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity > 0),
  -- THE COPY ON PURPOSE. This repeats the product's price, which 3NF would
  -- normally forbid, but it is a different fact: the price CHARGED on this sale.
  -- When the Label Printer goes from 129.00 to 139.00, last year's orders must
  -- still add up to what the customer actually paid. It depends on the whole key
  -- (this product, in this order), so it belongs here.
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  -- Deleting an order deletes its lines (they mean nothing without it).
  FOREIGN KEY (org_id, order_id)   REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Indexes for the joins and filters the tools will run. The primary keys already
-- index (org_id, <id>); these cover the foreign keys and the date range.
CREATE INDEX products_category_idx    ON products (org_id, category_id);
CREATE INDEX orders_customer_idx      ON orders (org_id, customer_id);
CREATE INDEX orders_date_idx          ON orders (org_id, order_date);
CREATE INDEX order_items_product_idx  ON order_items (org_id, product_id);

-- Load the sample data into the demo company. scripts/seed-my-company.ts copies
-- it into a real company. IDs are numbered alphabetically by name.
INSERT INTO categories (org_id, category_id, name)
SELECT 'org_demo_stockroom', row_number() OVER (ORDER BY category_name), category_name
FROM (SELECT DISTINCT category_name FROM staging.products_2nf) AS c;

INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT 'org_demo_stockroom', row_number() OVER (ORDER BY customer_name, customer_email),
       customer_name, customer_email, customer_city
FROM (SELECT DISTINCT customer_name, customer_email, customer_city FROM staging.orders_2nf) AS c;

INSERT INTO products (org_id, product_id, category_id, name, price)
SELECT 'org_demo_stockroom', row_number() OVER (ORDER BY p.product_name),
       c.category_id, p.product_name, p.price
FROM staging.products_2nf AS p
JOIN categories AS c ON c.org_id = 'org_demo_stockroom' AND c.name = p.category_name;

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT 'org_demo_stockroom', o.order_id, c.customer_id, o.order_date
FROM staging.orders_2nf AS o
JOIN customers AS c ON c.org_id = 'org_demo_stockroom' AND c.email = o.customer_email;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT 'org_demo_stockroom', i.order_id, p.product_id, i.quantity, i.unit_price
FROM staging.order_items_2nf AS i
JOIN products AS p ON p.org_id = 'org_demo_stockroom' AND p.name = i.product_name;

-- Safety check: the same order lines and the same money as the spreadsheet.
DO $$
DECLARE
  v_2nf_rows  bigint;  v_3nf_rows  bigint;
  v_2nf_total numeric; v_3nf_total numeric;
BEGIN
  SELECT count(*), sum(unit_price * quantity) INTO v_2nf_rows, v_2nf_total FROM staging.order_items_2nf;
  SELECT count(*), sum(unit_price * quantity) INTO v_3nf_rows, v_3nf_total
  FROM order_items WHERE org_id = 'org_demo_stockroom';
  IF v_2nf_rows <> v_3nf_rows OR v_2nf_total IS DISTINCT FROM v_3nf_total THEN
    RAISE EXCEPTION '3NF load changed the data: 2NF % lines / % vs 3NF % lines / %',
      v_2nf_rows, v_2nf_total, v_3nf_rows, v_3nf_total;
  END IF;
END $$;
