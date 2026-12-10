-- 0005: one conflicting row in the flat spreadsheet, on purpose.
--
-- The sheet loaded by 0001 has no customer with two cities, so the question
-- "why could the old spreadsheet give a customer two different cities?" had no
-- real example to point at. This adds one: a later order line (order 406) for
-- Amna Traders, typed with the city Islamabad instead of Lahore. Nothing in a
-- flat sheet stops that, because the city is retyped on every row.
--
-- Only staging.flat_sales changes. The normalized tables (0004) were loaded
-- before this row existed and are not touched, so this line is a sale the 3NF
-- tables never received: compare_designs reports both the second city and the
-- sheet's extra 6.20 of revenue. (Had this row been in the sheet before 0003,
-- the 2NF split would have stopped with a primary key error instead of quietly
-- keeping two cities: the normalized design refuses the conflict.)
INSERT INTO staging.flat_sales
  (order_id, order_date, customer_name, customer_email, customer_city,
   product_name, category_name, unit_price, quantity)
VALUES
  (406, DATE '2026-11-30', 'Amna Traders', 'orders@amnatraders.example', 'Islamabad',
   'Copy Paper A4 (ream)', 'Paper', 6.20, 1);
