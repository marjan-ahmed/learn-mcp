-- 0019: a monthly sales target for the sales.threshold_reached event (step 15).
--
-- company_settings.sales_threshold (0009) already means something else: the
-- ORDER total at or above which one sale needs attention (get_company_settings,
-- the monthly-sales-review skill). The event is about a whole MONTH's sales, a
-- number many times larger, so it gets its own setting instead of reusing that
-- one. 0 means off, like the order threshold; a new company has no target.
--
-- Schema change only, no rows touched, so no app.tenant_id is needed. The
-- table's row-level security and grants (0009) cover the new column; the
-- connector role's UPDATE on company_settings is table-wide.

ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS monthly_sales_threshold numeric(14, 2) NOT NULL DEFAULT 0
    CHECK (monthly_sales_threshold >= 0);
