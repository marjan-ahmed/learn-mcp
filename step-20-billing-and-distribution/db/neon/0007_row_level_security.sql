-- 0007: row-level security on every business table (book lessons 19.8 to 19.10).
--
-- Until now the only thing keeping company A out of company B's rows was the
-- `org_id = $1` in every query. One forgotten WHERE clause would leak. From
-- here the database itself enforces it: every query sees and writes only the
-- rows of the company set for the current transaction, whatever its SQL says.
--
-- How a request sets its company (src/db/tenant.ts, forTenant):
--   BEGIN;
--   SELECT set_config('app.tenant_id', $1, true);  -- $1 = org id from the verified token
--   ... the tool's queries ...
--   COMMIT;
-- The `true` makes the setting LOCAL to that transaction, so it vanishes at
-- COMMIT or ROLLBACK and can't leak to the next request that borrows the same
-- pooled Hyperdrive connection.
--
-- The policy, the same on all five tables:
--   USING      (org_id = current_setting('app.tenant_id', true))  -> which rows a query can SEE
--                                                                   (SELECT, and the rows UPDATE/DELETE may touch)
--   WITH CHECK (org_id = current_setting('app.tenant_id', true))  -> which rows a query may WRITE
--                                                                   (INSERT, and the new version of an UPDATE)
-- current_setting(..., true) returns NULL (or '' after an earlier transaction
-- on the same connection) when no company was set. `org_id = NULL` is never
-- true, so a query with no company sees NOTHING and can write nothing: the
-- safe default is "no rows", not "all rows".
--
-- TO PUBLIC, not only TO stockroom_app: a policy for one role leaves every
-- other role with no policy at all, which under FORCE means "no rows" for them
-- and, worse, invites someone to "fix" it with a permissive policy later. One
-- policy for everyone keeps one rule.
--
-- ENABLE turns the policies on for ordinary roles. FORCE applies them to the
-- table's OWNER too (owners skip policies otherwise). BUT a role with
-- BYPASSRLS skips them even under FORCE, and stockroom_owner was made in the
-- Neon console, so it is in neon_superuser and has BYPASSRLS (NOTES.md,
-- prompt 6). The seed and migration scripts set the company anyway, so they
-- keep working the day the owner loses BYPASSRLS.
--
-- This file is written to be safe to re-run (DROP POLICY IF EXISTS first), but
-- the runner applies it once, inside one transaction.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers', 'categories', 'products', 'orders', 'order_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      $p$CREATE POLICY tenant_isolation ON %I
           AS PERMISSIVE
           FOR ALL
           TO PUBLIC
           USING      (org_id = current_setting('app.tenant_id', true))
           WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$,
      t);
  END LOOP;
END
$$;

-- TRUNCATE is not a row operation, so row-level security never sees it: a
-- TRUNCATE would empty the table for EVERY company. stockroom_app never had it
-- (0006). Take it from PUBLIC and from the owner too: an owner's privileges are
-- revocable like anyone's (it can grant them back on purpose, as a visible,
-- reviewed migration). current_user is whoever runs the migrations, so the
-- owner's name isn't hard-coded here.
REVOKE TRUNCATE ON customers, categories, products, orders, order_items FROM PUBLIC;
REVOKE TRUNCATE ON customers, categories, products, orders, order_items FROM stockroom_app;
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON customers, categories, products, orders, order_items FROM %I', current_user);
END
$$;

-- Functions. A SECURITY DEFINER function runs with its OWNER's rights, so one
-- the connector role could call would let it read past every policy (the owner
-- has BYPASSRLS). There are none today; this makes sure a future one isn't
-- callable by default. PostgreSQL grants EXECUTE on new functions to PUBLIC,
-- so take that away for existing functions in our schemas and for every
-- function this role creates from now on. A function the Worker really needs
-- then gets an explicit GRANT EXECUTE ... TO stockroom_app in a reviewed
-- migration. (Functions owned by extensions or by Neon are not ours to change;
-- test/rls-gaps.test.ts checks that none of them is a SECURITY DEFINER the
-- connector role can reach.)
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, staging FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Views. A view runs with its OWNER's rights unless it is created WITH
-- (security_invoker = true), so a plain view over orders would show the
-- connector role every company's rows. A materialized view is a stored copy
-- with no policies at all. There are none today, and stockroom_app can't
-- create objects (0006); test/rls-gaps.test.ts fails if one it can read ever
-- appears.
