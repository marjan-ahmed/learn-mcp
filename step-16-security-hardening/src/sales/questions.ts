// The ten business questions answer_business_question can run. Each one is a
// fixed SQL statement written and reviewed here; the model only picks a name
// from this list and may pass a date range and a row limit. It can never send
// SQL of its own (book lesson 19.3: read SQL before you trust it).
//
// Every statement starts with the same `p` row, which holds the four parameters:
//   $1 = the caller's company (org_id, from the verified token, never tool input)
//   $2 = from date, $3 = to date (either may be null: no limit on that side)
//   $4 = how many rows at most
// Values travel separately from the SQL ($1, $2, ...), so nothing a user types
// can change what a statement does. Every join also matches org_id, so a query
// can only ever read the caller's own company.
//
// Revenue is quantity x order_items.unit_price, the price charged on each sale
// (the copy kept on purpose in db/neon/0004), not today's catalog price.

export const QUESTION_NAMES = [
  "monthly_revenue",
  "top_products",
  "top_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "orders_per_customer",
  "slow_moving_products",
  "inactive_customers",
  "largest_orders",
] as const;
export type QuestionName = (typeof QUESTION_NAMES)[number];

type Question = { summary: string; sql: string };

// The parameters, typed once, so every statement can use p.org_id, p.d_from,
// p.d_to and p.lim. Exported: get_sales_summary (src/sales/summary.ts) builds
// on the same two pieces, so both tools count revenue the same way. (Postgres must know each parameter's type, and every
// statement must use all four.)
export const PARAMS = `p AS (SELECT $1::text AS org_id, $2::date AS d_from, $3::date AS d_to, $4::int AS lim)`;

// Every order line of the caller's company inside the date range.
export const LINES = `lines AS (
  SELECT o.order_id, o.order_date, o.customer_id, i.product_id, i.quantity,
         i.quantity * i.unit_price AS amount
  FROM p
  JOIN orders o      ON o.org_id = p.org_id
  JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
  WHERE (p.d_from IS NULL OR o.order_date >= p.d_from)
    AND (p.d_to   IS NULL OR o.order_date <= p.d_to)
)`;

export const QUESTIONS: Record<QuestionName, Question> = {
  monthly_revenue: {
    summary: "Revenue and number of orders for each month",
    sql: `WITH ${PARAMS}, ${LINES}
      SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
             count(DISTINCT order_id)::int  AS orders,
             round(sum(amount), 2)::float8  AS revenue
      FROM lines
      GROUP BY 1
      ORDER BY 1`,
  },
  top_products: {
    summary: "Best-selling products by revenue",
    sql: `WITH ${PARAMS}, ${LINES}
      SELECT pr.name AS product, cat.name AS category,
             sum(l.quantity)::int            AS units,
             round(sum(l.amount), 2)::float8 AS revenue
      FROM lines l
      CROSS JOIN p
      JOIN products pr    ON pr.org_id = p.org_id AND pr.product_id = l.product_id
      JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = pr.category_id
      GROUP BY pr.name, cat.name
      ORDER BY revenue DESC, product
      LIMIT (SELECT lim FROM p)`,
  },
  top_customers: {
    summary: "Customers who spent the most",
    sql: `WITH ${PARAMS}, ${LINES}
      SELECT c.name AS customer, c.city,
             count(DISTINCT l.order_id)::int AS orders,
             round(sum(l.amount), 2)::float8 AS revenue
      FROM lines l
      CROSS JOIN p
      JOIN customers c ON c.org_id = p.org_id AND c.customer_id = l.customer_id
      GROUP BY c.name, c.city
      ORDER BY revenue DESC, customer
      LIMIT (SELECT lim FROM p)`,
  },
  revenue_by_category: {
    summary: "Units and revenue for each product category",
    sql: `WITH ${PARAMS}, ${LINES}
      SELECT cat.name AS category,
             sum(l.quantity)::int            AS units,
             round(sum(l.amount), 2)::float8 AS revenue
      FROM lines l
      CROSS JOIN p
      JOIN products pr    ON pr.org_id = p.org_id AND pr.product_id = l.product_id
      JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = pr.category_id
      GROUP BY cat.name
      ORDER BY revenue DESC, category`,
  },
  revenue_by_city: {
    summary: "Customers, orders and revenue for each customer city",
    sql: `WITH ${PARAMS}, ${LINES}
      SELECT c.city,
             count(DISTINCT c.customer_id)::int AS customers,
             count(DISTINCT l.order_id)::int    AS orders,
             round(sum(l.amount), 2)::float8    AS revenue
      FROM lines l
      CROSS JOIN p
      JOIN customers c ON c.org_id = p.org_id AND c.customer_id = l.customer_id
      GROUP BY c.city
      ORDER BY revenue DESC, city`,
  },
  average_order_value: {
    summary: "Number of orders, total revenue and the average value of one order",
    sql: `WITH ${PARAMS}, ${LINES}
      SELECT count(*)::int                      AS orders,
             coalesce(round(sum(total), 2), 0)::float8 AS revenue,
             round(avg(total), 2)::float8       AS average_order_value
      FROM (SELECT order_id, sum(amount) AS total FROM lines GROUP BY order_id) AS per_order`,
  },
  orders_per_customer: {
    summary: "How often each customer orders, with their first and last order",
    sql: `WITH ${PARAMS}, ${LINES}
      SELECT c.name AS customer, c.city,
             count(DISTINCT l.order_id)::int              AS orders,
             to_char(min(l.order_date), 'YYYY-MM-DD')     AS first_order,
             to_char(max(l.order_date), 'YYYY-MM-DD')     AS last_order
      FROM lines l
      CROSS JOIN p
      JOIN customers c ON c.org_id = p.org_id AND c.customer_id = l.customer_id
      GROUP BY c.name, c.city
      ORDER BY orders DESC, customer
      LIMIT (SELECT lim FROM p)`,
  },
  slow_moving_products: {
    summary: "Products that sold the fewest units (including any that sold none)",
    // Starts from products, not from sales, so a product with no sales in the
    // range still shows up, with 0 units: exactly the ones a buyer worries about.
    sql: `WITH ${PARAMS}, ${LINES}
      SELECT pr.name AS product, cat.name AS category,
             coalesce(s.units, 0)::int              AS units,
             coalesce(round(s.revenue, 2), 0)::float8 AS revenue
      FROM p
      JOIN products pr    ON pr.org_id = p.org_id
      JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = pr.category_id
      LEFT JOIN (SELECT product_id, sum(quantity) AS units, sum(amount) AS revenue
                 FROM lines GROUP BY product_id) s ON s.product_id = pr.product_id
      ORDER BY units, product
      LIMIT (SELECT lim FROM p)`,
  },
  inactive_customers: {
    summary:
      "Customers with no order in the period (by default the 90 days up to the company's latest order)",
    sql: `WITH ${PARAMS},
      period AS (
        SELECT p.org_id,
               coalesce(p.d_from, coalesce(p.d_to, (SELECT max(order_date) FROM orders WHERE org_id = p.org_id)) - 90) AS d_from,
               coalesce(p.d_to, (SELECT max(order_date) FROM orders WHERE org_id = p.org_id)) AS d_to
        FROM p
      )
      SELECT c.name AS customer, c.city,
             to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
             to_char(period.d_from, 'YYYY-MM-DD')     AS period_from,
             to_char(period.d_to, 'YYYY-MM-DD')       AS period_to
      FROM period
      JOIN customers c   ON c.org_id = period.org_id
      LEFT JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      GROUP BY c.name, c.city, period.d_from, period.d_to
      -- No order inside the period (or no order at all).
      HAVING count(o.order_id) = 0 OR NOT bool_or(o.order_date BETWEEN period.d_from AND period.d_to)
      ORDER BY last_order NULLS FIRST, customer
      LIMIT (SELECT lim FROM p)`,
  },
  largest_orders: {
    summary: "The orders with the highest total value",
    sql: `WITH ${PARAMS}, ${LINES}
      SELECT l.order_id,
             to_char(l.order_date, 'YYYY-MM-DD') AS order_date,
             c.name                              AS customer,
             count(*)::int                       AS lines,
             round(sum(l.amount), 2)::float8     AS total
      FROM lines l
      CROSS JOIN p
      JOIN customers c ON c.org_id = p.org_id AND c.customer_id = l.customer_id
      GROUP BY l.order_id, l.order_date, c.name
      ORDER BY total DESC, l.order_id
      LIMIT (SELECT lim FROM p)`,
  },
};
