-- 0008: the tenants table: which company lives where (book lessons 19.7, 19.9).
--
-- Before this file the server had one database and one rule: every company is
-- in the shared tables, kept apart by row-level security. Step 7 adds an
-- enterprise tier whose company has its own Neon database, so the server needs
-- to know, per company, which isolation model it bought and which Hyperdrive
-- binding reaches it.
--
--   org_id           the company (the organization id from Better Auth, D1)
--   tier             'shared' (shared tables + RLS) or 'enterprise' (own database)
--   database_binding the Worker binding that reaches that database:
--                    'HYPERDRIVE' or 'HYPERDRIVE_ENTERPRISE'
--
-- A company with NO row is shared tier. That is the default on purpose
-- (TENANCY.md, decision 5): a missing row falls back to the shared,
-- row-level-security path, never to someone else's database.
--
-- The table is under row-level security like the business tables: a company
-- can read its own row and no other. The connector role gets SELECT only.
-- Changing a company's tier is an operator action (the owner), not something
-- a tool does, so no INSERT/UPDATE/DELETE is granted here.

CREATE TABLE IF NOT EXISTS tenants (
  org_id           text        PRIMARY KEY,
  tier             text        NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared', 'enterprise')),
  database_binding text        NOT NULL DEFAULT 'HYPERDRIVE',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON tenants;
CREATE POLICY tenant_isolation ON tenants
  AS PERMISSIVE
  FOR ALL
  TO PUBLIC
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The router reads this table inside the caller's transaction, so the
-- connector role needs SELECT. It never writes it.
GRANT SELECT ON tenants TO stockroom_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON tenants FROM stockroom_app;

-- TRUNCATE is not a row operation, so RLS never sees it: take it from PUBLIC
-- and from the owner too, exactly as 0007 does for the business tables.
REVOKE TRUNCATE ON tenants FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON tenants FROM %I', current_user);
END
$$;

-- Security-definer functions and owner-rights views are the two other ways
-- past RLS (0007). There are none in this database; test/rls-gaps.test.ts
-- keeps checking that none appears.
