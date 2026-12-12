# Tools and what the AI app shows

| Question you are answering | Tool | What the AI app can show |
| --- | --- | --- |
| Revenue and orders for a month, and the month before | `get_sales_summary` with `group_by: "month"` | A sales chart (columns over time) |
| Best products | `get_sales_summary` with `group_by: "product"` | A sales chart (ranked bars) |
| Best customers | `get_sales_summary` with `group_by: "customer"` | A sales chart (ranked bars) |
| Individual orders, or the orders behind one customer or product | `list_orders` | An orders table with a button to load more |
| The company's currency and attention threshold | `get_company_settings` | Text only |

Notes

- A client that cannot show these screens still gets a short text result from every tool, so the review works in text too.
- Product and customer rows carry ids. Pass them to `list_orders` as `product_id` or `customer_id`.
- `get_sales_summary` returns at most 24 groups. `list_orders` returns at most 50 orders a page.
