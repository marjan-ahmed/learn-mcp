# Step 05 notes

**Live MCP URL:** https://learn-mcp-step-05.marjanahmed-dev.workers.dev/mcp

## Neon for this step

Neon project `learn-mcp` (aws-us-east-1, Postgres 17, database `stockroom`). Branches: `main` (empty start) → `step-05` (the deployed Worker, graded; migrations 0001 to 0005 applied on 2026-12-06) → `dev` (local runs, experiments and the tests). Sign-in data stays in D1; business data is in Neon. Two migration folders: `db/d1-auth/` (sign-in tables, `npx wrangler d1 migrations apply learn-mcp-step-05-auth`) and `db/neon/` (business tables, `npm run db:migrate`).

## Normalization walkthrough

The spreadsheet arrives as `staging.flat_sales` (migration `0001`): 805 rows, one per order line, with the customer and the product repeated on every row. It stays untouched as the raw import. Each normal form below is one migration that reads the previous table and writes the next one, and each ends with a safety check that the number of order lines and the total of price × quantity (116,258.65) have not changed. If they had, the migration would fail and be rolled back.

**The three anomalies the flat table causes** (each shown on the dev branch inside a transaction that was rolled back):

- **Update:** changing Amna Traders' city on only their latest row left one customer in two cities (33 rows Lahore, 1 row Islamabad).
- **Insert:** a new product (Price Gun) could not be saved before anyone bought it (`null value in column "order_id" ... violates not-null constraint`), and faking an order to get it in invented a customer "???".
- **Delete:** cancelling order 405, Zara Bakers' only order, erased Zara Bakers' email and city.

### 1NF (`0002_first_normal_form.sql` → `staging.sales_1nf`)

- **Rule:** every cell holds one value, and every row can be identified by a key.
- **What broke it:** `product_name`, `category_name` and `unit_price` in orders 401 to 404. Several products were typed into one cell (`Copy Paper A4 (ream), Packing Tape (6 rolls)`) and their prices added together (14.00). The only key was `sheet_row`, a spreadsheet line number.
- **Fix:** split each list cell into one row per product, with the key `(order_id, product_name)`. Each piece takes its category and price from the product's ordinary rows, and the quantity is copied to each piece (an assumption to confirm with a real client).
- **Result:** 805 → 810 rows, no list cells left, the same total. "How many Packing Tape were sold?" now has one answer, 372, including the tape hidden in orders 402 and 404.

### 2NF (`0003_second_normal_form.sql` → `staging.orders_2nf`, `staging.products_2nf`, `staging.order_items_2nf`)

- **Rule:** when the key has two or more columns, every other column depends on the whole key, not just part of it.
- **What broke it:** with the key `(order_id, product_name)`, the columns `order_date`, `customer_name`, `customer_email` and `customer_city` depend on `order_id` alone, and `category_name` and the catalog price depend on `product_name` alone. Only `quantity` and the price charged on the line need both.
- **Fix:** orders (once per order), products (once per product) and order items (once per line). If an order had two dates or a product two prices, the primary keys would refuse the duplicates and the migration would fail instead of hiding the conflict.
- **Result:** 405 orders, 10 products, 810 order lines, the same total.

### 3NF (`0004_third_normal_form.sql` → `customers`, `categories`, `products`, `orders`, `order_items`)

- **Rule:** every column depends on the key, the whole key and nothing but the key. No column may depend on another non-key column.
- **What broke it:** in orders, `order_id → customer_email → customer_name, customer_city`. The city is a fact about the customer, which caused the update and delete anomalies. In products, `product_name → category_name`. A category is its own thing: spelled once, and able to exist with no products.
- **Fix:** `customers` and `categories` get their own tables, and orders and products point at them with foreign keys. These are the real tables the tools will read, in the `public` schema, with `org_id` in every key and NOT NULL, CHECK and UNIQUE constraints. The sample data is loaded into the demo company `org_demo_stockroom`.
- **Result (demo company):** 13 customers, 4 categories, 10 products, 405 orders, 810 order lines, the same total of 116,258.65.
- **The anomalies are gone** (checked in rolled-back transactions):
  - Changing Amna Traders' city is one `UPDATE` of one row, and all 41 of their orders see the new city.
  - The Price Gun can be added to `products` with no order.
  - Deleting order 405 leaves Zara Bakers in `customers`.

### A conflicting row on purpose (`0005_conflicting_city_row.sql`)

The sheet from `0001` had no customer with two cities, so the question "why could the old spreadsheet give a customer two different cities?" had nothing real to point at. Migration `0005` adds exactly one row to `staging.flat_sales`: order 406 for Amna Traders (same name and email), typed with the city **Islamabad** instead of Lahore, for one ream of Copy Paper A4 at 6.20. Nothing in a flat sheet stops this, because the city is retyped on every row.

- The sheet is now 806 rows and 116,264.85. Amna Traders has 75 rows in Lahore and 1 in Islamabad.
- The normalized tables are not touched (still 810 order lines and 116,258.65 for a seeded company), because they were loaded by `0004` before this row existed. `compare_designs` → `revenue_total` reports the 6.20 difference and names order 406 as the line that never reached the tables.
- `compare_designs` → `customer_copies` now names the customer, both cities and the rows, and says the `customers` table keeps one city (Lahore).
- Had this row been in the sheet before `0003`, the 2NF split would have stopped with a primary key error instead of quietly keeping two cities: the normalized design refuses the conflict.

### The copy on purpose: `order_items.unit_price`

`products.price` is today's catalog price, and `order_items.unit_price` is what the customer was charged on that sale. They are different facts that happen to be equal today. If the Label Printer goes from 129.00 to 139.00 next month, last year's orders must still add up to what was charged. So the sale price is stored on the order line. It depends on the whole key of that line (this product, in this order), which is why it belongs there.

### The company in every key (book lesson 19.7)

Every primary key starts with `org_id`, for example `PRIMARY KEY (org_id, order_id)`, and every foreign key includes it, for example `FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)`. A row can therefore only point at a row of the same company. `org_id` is the Better Auth organization id: it lives in D1, so Postgres cannot check it with a foreign key, and the server always takes it from the verified token, never from tool input.

Checked on the dev branch, each inside a transaction that was rolled back:

- **Cross-company foreign key:** an order for `org_other_company` naming customer 1 (who belongs to the demo company) was refused: `insert or update on table "orders" violates foreign key constraint "orders_org_id_customer_id_fkey"`.
- **UNIQUE:** a second demo customer with Amna Traders' email was refused: `duplicate key value violates unique constraint "customers_org_id_email_key"`.
- **CHECK:** an order line with quantity 0 was refused: `new row for relation "order_items" violates check constraint "order_items_quantity_check"`.
- **NOT NULL:** a customer with no city was refused: `null value in column "city" of relation "customers" violates not-null constraint`. So was an order with no date: `null value in column "order_date" of relation "orders" violates not-null constraint`.
- **Deleting a parent that still has children:** deleting Amna Traders while they have orders was refused: `update or delete on table "customers" violates foreign key constraint "orders_org_id_customer_id_fkey" on table "orders"`.

## ER diagram

```mermaid
erDiagram
  customers ||--o{ orders : places
  orders ||--|{ order_items : contains
  products ||--o{ order_items : "sold in"
  categories ||--o{ products : groups
  customers {
    text org_id PK
    int customer_id PK
    text name
    text email "UNIQUE per org"
    text city
  }
  categories {
    text org_id PK
    int category_id PK
    text name "UNIQUE per org"
  }
  products {
    text org_id PK
    int product_id PK
    int category_id FK
    text name "UNIQUE per org"
    numeric price "catalog price today"
  }
  orders {
    text org_id PK
    int order_id PK
    int customer_id FK
    date order_date
  }
  order_items {
    text org_id PK
    int order_id PK
    int product_id PK
    int quantity "CHECK > 0"
    numeric unit_price "price on this sale"
  }
```

Every foreign key is `(org_id, …)` to `(org_id, …)`, so each relationship stays inside one company.

## Seeding a company

`npm run db:seed -- <your company id>` copies the demo company's rows into your company in one transaction, so it copies everything or nothing. Running it twice copies nothing new. It uses the `DATABASE_URL` in `.dev.vars` (the dev branch); to seed the step-05 branch, set `DATABASE_URL` in the shell first.

Your company id is your organization's row in the sign-in database. Sign in to this step's server once (a personal company is created for you), then run, with `--local` for `npm run dev` or `--remote` for the deployed Worker:

```
npx wrangler d1 execute learn-mcp-step-05-auth --remote --command "SELECT o.id, o.name, u.email FROM organization o JOIN member m ON m.organizationId = o.id JOIN user u ON u.id = m.userId"
```

Tested on dev with a throwaway company `org_seed_test_01`: the first run copied 4 categories, 13 customers, 10 products, 405 orders and 810 order lines; the second run copied 0 of each; the test company was then deleted, and the demo company still had its 405 orders and 810 lines.

## Practice

Practice: 1 C, 2 A, 3 B, 4 B, 5 D, 6 C, 7 B, 8 D, 9 C, 10 B

| Q | My answer | Right answer | ✅/❌ | Domain/objective | If wrong: lesson I will read |
|---|---|---|---|---|---|
| Q1 | C | C | ✅ | Domain 6, Prompt and Context Engineering (6.3) | - |
| Q2 | A | A | ✅ | Domain 6, Prompt and Context Engineering (6.3) | - |
| Q3 | B | D | ❌ | Domain 3, Claude Code (3.1) | [12.6 Many sessions at once: a coordinator, threads and side chats](https://agentfactory.panaversity.org/building-ai-workers/agentic-coding/many-sessions/) |
| Q4 | B | B | ✅ | Domain 7, Security and Safety (7.2) | - |
| Q5 | D | A | ❌ | Domain 7, Security and Safety (7.1) | [19.3 How do you read SQL an agent wrote?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/reading-sql/) |
| Q6 | C | C | ✅ | Domain 2, Applications and Integration (2.3) | - |
| Q7 | B | B | ✅ | Domain 7, Security and Safety (7.3) | - |
| Q8 | D | D | ✅ | Domain 3, Claude Code (3.2) | - |
| Q9 | C | A | ❌ | Domain 8, Tools and MCP (8.1) | [17.2 How does the model pick the right tool?](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/a-tool-is-its-description/) |
| Q10 | B | C | ❌ | Domain 4, Eval, Testing, and Debugging (4.1) | [19.3 How do you read SQL an agent wrote?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/reading-sql/) |

**Score: 6/10**

## Reflection

(Marjan: three lines in your own words: what you learned, what was hard and how you got past it, what you will learn next on your own.)


- **What I learned**: I learned many new interesting things like all 3 normal forms (NF's), sql quries, why parametrized query helps us to change to make our server more safer and efficient and why we use neon instead of existing d1 Cloudflae database
- **What was hard**: The hard thing thing to understand the concept of normal forms, but I cover by seeing multiple yt videos and now I have enough knowledge about what a good db looks like and how we can eliminate errors and make it cost-effective
- **what I will learn next on my own**: i was searching about the RLS Policies, but on the next step it already covers, so it will be best