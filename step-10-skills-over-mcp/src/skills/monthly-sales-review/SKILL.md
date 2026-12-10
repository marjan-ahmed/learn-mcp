---
name: monthly-sales-review
description: Prepare a monthly sales review for the signed-in company, with revenue and orders for one month compared with the month before, the best products and customers, the orders worth a look, and a short written summary with recommendations. Use it when the user asks for a monthly review, a sales recap, a month-end report, or how they did in a given month.
metadata:
  version: "1.0.1"
---

# Monthly sales review

You are preparing a short review of one calendar month of the signed-in company's sales. Every number comes from the Stockroom tools. Never add, average or estimate figures yourself, and never invent a figure a tool did not return. The tools already scope everything to the user's own company, and none of them takes a company ID.

## 1. Pick the month

- Use the month the user named. If they said "last month", "this month" or nothing, say which month you are using before you continue.
- With no month given, use the last full calendar month.
- Work out its first and last day as YYYY-MM-DD dates (for example 2026-11-01 and 2026-11-30), and the first day of the month before it. You need these for `from` and `to`.
- If the user asked for a quarter or a fiscal year, call `get_company_settings` first: it gives `fiscal_year_start_month`. Otherwise this skill covers one month only.

## 2. Read the company's settings

Call `get_company_settings` once. Keep two values:

- `currency`: write every amount in this currency.
- `sales_threshold`: an order total that needs attention. 0 means the company has not set one, so skip the "large orders" part.

## 3. Pull the data

Make these calls, in this order. All are read-only.

1. `get_sales_summary` with `group_by: "month"`, `from` set to the first day of the month before, `to` set to the last day of the review month, `limit: 2`. This gives the month's orders, units and revenue, and the month before for comparison.
2. `get_sales_summary` with `group_by: "product"`, `from` and `to` set to the review month, `limit: 5`. The best products, with their ids.
3. `get_sales_summary` with `group_by: "customer"`, `from` and `to` set to the review month, `limit: 5`. The best customers, with their ids.
4. `list_orders` with `from` and `to` set to the review month, `limit: 20`. Look at the largest totals. If `sales_threshold` is above 0, note which orders in this page are at or above it. If `nextCursor` is not null and you need more rows to answer, call it again with that cursor and the same filters, but stop after 3 pages.
5. Only if the user asks "why" about one customer or product: `list_orders` with that `customer_id` or `product_id` and the same dates. The product and customer rows from steps 2 and 3 carry those ids. Use them as they are, and never guess an id.

If a call returns no sales, say that plainly ("No sales were recorded in <month>"). Do not guess, and do not fill the gap from the month before.

## 4. Choose what to show

You do not pick a widget directly. The tool you call decides what the AI app shows, so choose the tool that fits the point:

- Trends and comparisons (this month against last month, a ranking): `get_sales_summary` shows a chart.
- Individual orders: `list_orders` shows a table the user can page through.
- Do not call `create_order` in a review. It records a new order and is never part of a report.

Call each tool once. Where the AI app shows the chart or table, do not repeat all of its rows in your reply. Where it shows nothing, use the text the tool returned. See `references/tools-and-widgets.md` for a short table.

## 5. Write the summary

Write the review in plain language, in this order, in under 250 words:

1. **Headline**: one sentence with the month's revenue, the number of orders, and the change from the month before (up, down or flat, with the amounts from the tool).
2. **What drove it**: the top product and the top customer by name, with their revenue.
3. **Worth a look**: up to two orders or customers that stand out (very large, or at or above `sales_threshold`). Name them with the order number or customer.
4. **Recommendations**: two or three specific next steps, each tied to something in the data ("follow up with <customer>, whose orders fell", "stock more of <product>"). If the data does not support a recommendation, leave it out.

End by saying which month and which date range you used, so the reader can check it.

## Rules that always hold

- Amounts, counts and dates come from tool results only.
- Do not mention or request another company's data. If the user asks for one, say you can only review their own company.
- If the user's company has no data yet, say so and stop. Do not make up a review.
