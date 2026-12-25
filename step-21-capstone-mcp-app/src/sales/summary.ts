import { LINES, PARAMS, QUESTIONS } from "./questions";
import { GROUP_BY, type GroupBy } from "./summary-schema";

// The list of groupings (and the widget's copy of it) lives in summary-schema.ts.
export { GROUP_BY, type GroupBy };

// get_sales_summary: totals grouped by month, product or customer.
//
// Built from the same pieces as answer_business_question (PARAMS and LINES in
// questions.ts), so revenue is counted exactly the same way in both tools:
// quantity x the unit_price charged on each sale. The overall totals ARE the
// average_order_value question, reused as it is.
//
// Parameters: $1 org_id (from the token), $2 from, $3 to, $4 how many groups.
// Each statement also returns total_groups (a window count taken before the
// LIMIT), so the tool can say how many groups it left out.

export const SUMMARY_SQL: Record<GroupBy, string> = {
  // The latest N months, shown oldest to newest so they read like a timeline.
  month: `WITH ${PARAMS}, ${LINES},
    by_month AS (
      SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
             count(DISTINCT order_id)::int  AS orders,
             sum(quantity)::int             AS units,
             round(sum(amount), 2)::float8  AS revenue,
             count(*) OVER ()::int          AS total_groups
      FROM lines
      GROUP BY 1
      ORDER BY 1 DESC
      LIMIT (SELECT lim FROM p)
    )
    SELECT * FROM by_month ORDER BY month`,

  // Ids are included so the model can pass one straight to list_orders.
  product: `WITH ${PARAMS}, ${LINES}
    SELECT pr.product_id, pr.name AS product, cat.name AS category,
           count(DISTINCT l.order_id)::int AS orders,
           sum(l.quantity)::int            AS units,
           round(sum(l.amount), 2)::float8 AS revenue,
           count(*) OVER ()::int           AS total_groups
    FROM lines l
    CROSS JOIN p
    JOIN products pr    ON pr.org_id = p.org_id AND pr.product_id = l.product_id
    JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = pr.category_id
    GROUP BY pr.product_id, pr.name, cat.name
    ORDER BY revenue DESC, product
    LIMIT (SELECT lim FROM p)`,

  customer: `WITH ${PARAMS}, ${LINES}
    SELECT c.customer_id, c.name AS customer, c.city,
           count(DISTINCT l.order_id)::int AS orders,
           sum(l.quantity)::int            AS units,
           round(sum(l.amount), 2)::float8 AS revenue,
           count(*) OVER ()::int           AS total_groups
    FROM lines l
    CROSS JOIN p
    JOIN customers c ON c.org_id = p.org_id AND c.customer_id = l.customer_id
    GROUP BY c.customer_id, c.name, c.city
    ORDER BY revenue DESC, customer
    LIMIT (SELECT lim FROM p)`,
};

// orders, revenue, average_order_value for the whole period.
export const TOTALS_SQL = QUESTIONS.average_order_value.sql;
