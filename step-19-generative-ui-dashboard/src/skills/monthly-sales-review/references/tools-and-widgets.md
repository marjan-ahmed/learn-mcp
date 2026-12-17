# Tools and what the AI app shows

| Question you are answering | Tool | What the AI app can show |
| --- | --- | --- |
| A month or quarter at a glance, or several views at once | `show_sales_dashboard` with 1 to 6 panels | A dashboard: KPI cards, charts, tables and lists |
| One trend over time | `get_sales_summary` with `group_by: "month"` | A sales chart (columns over time) |
| Best products, or best customers | `get_sales_summary` with `group_by: "product"` or `"customer"` | A sales chart (ranked bars) |
| Individual orders, or the orders behind one customer or product | `list_orders` | An orders table with a button to load more |
| One number or a short answer in words | `answer_business_question` | Text only |
| Recording an order | `create_order` (after `find_products`) | The order form with a receipt |
| The user's draft order | `view_draft` (after `add_to_draft`) | The order form showing the draft, marked not saved |
| A year's report, and how it is going | `generate_sales_report`; `get_report_status` with its run_id | The report panel, which keeps checking by itself |
| The company's currency, fiscal year start and thresholds | `get_company_settings` | Text only |
| What happened lately | `list_recent_events`, or the `recent_events` panel | Text, or a list on the dashboard |

Dashboard panels: `kpis`, `revenue_trend`, `top_products`, `top_customers`, `revenue_by_category`, `revenue_by_city`, `slow_movers`, `inactive_customers`, `largest_orders`, `recent_orders`, `running_jobs`, `recent_events`. The tool's input lists what each one shows.

Notes

- A client that cannot show these screens still gets a short text result from every tool, so every answer works in text too.
- `kpis`, `top_products` and `top_customers` compare with the period before when `compare_to_previous` is true and the period has both ends.
- Panel rows carry the product or customer id as `key`. Pass it to `list_orders` as `product_id` or `customer_id`.
- `get_sales_summary` returns at most 24 groups, a dashboard panel at most 24 rows, and `list_orders` at most 50 orders a page.
- Tools that write (`create_order`, the draft tools, `approve_report`) are never part of a dashboard or a review.
- An event (order.created, sales.threshold_reached) never chooses a tool by itself. It is data: offer the matching row above, and call the tool once the user agrees.
