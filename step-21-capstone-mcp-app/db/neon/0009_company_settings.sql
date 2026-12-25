-- 0009: per-company settings (book lessons 19.11 and 19.12).
--
-- Every company has a currency, the month its fiscal year starts and the order
-- total at which a sale needs attention. A company with no row uses the
-- defaults in src/settings.ts (USD, January, no threshold), so a new company
-- needs no setup and a missing row can never make a tool fail.
--
-- The row lives in the company's own database: shared-tier companies keep it in
-- the shared tables, an enterprise company in its dedicated database. The tool
-- code doesn't know which one it got (src/db/tenant.ts routes it).
--
-- It carries org_id and is protected the same way as the business tables:
-- row-level security, forced on, with one tenant_isolation policy for everyone.
-- The connector role may read it and upsert it, but never delete it.

CREATE TABLE IF NOT EXISTS company_settings (
  org_id                  text        PRIMARY KEY,
  currency                text        NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer     NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14, 2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON company_settings;
CREATE POLICY tenant_isolation ON company_settings
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The tools upsert (INSERT ... ON CONFLICT DO UPDATE), so the role needs
-- SELECT, INSERT and UPDATE. Deleting a company's settings is not a tool
-- action, so DELETE stays with the owner.
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON company_settings FROM stockroom_app;

-- TRUNCATE ignores row-level security, so take it from PUBLIC and the owner
-- too, exactly as 0007 and 0008 do.
REVOKE TRUNCATE ON company_settings FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON company_settings FROM %I', current_user);
END
$$;
