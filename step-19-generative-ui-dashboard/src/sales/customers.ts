// Step 19: find_customers (src/tools/find-customers.ts). Found in the ChatGPT
// eval: with no way to look a customer up by name, the model called list_orders
// and get_sales_summary to find an id, and each opened a table or a chart the
// user never asked for. This query answers that one need and shows nothing.
//
// $1 is the company, $2 a text[] of words (src/search.ts nameWords: lower case,
// LIKE's % and _ escaped), $3 the limit. Every word must appear in the name or
// the city, so "amna traders" and "amna lahore" both find Amna Traders, Lahore.
// No email: a lookup needs the id, name and city, and nothing more personal.
export const FIND_CUSTOMERS_SQL = `
  SELECT c.customer_id,
         c.name,
         c.city,
         count(o.order_id)::int        AS orders,
         max(o.order_date)::text        AS last_order
    FROM customers c
    LEFT JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
   WHERE c.org_id = $1
     AND NOT EXISTS (
           SELECT 1 FROM unnest($2::text[]) AS w
            WHERE c.name NOT ILIKE '%' || w || '%' AND c.city NOT ILIKE '%' || w || '%')
   GROUP BY c.customer_id, c.name, c.city
   ORDER BY c.name
   LIMIT $3
`;

export const MAX_CUSTOMERS = 10;
