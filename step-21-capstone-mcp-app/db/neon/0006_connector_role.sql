-- 0006: the connector role the Worker uses (book lessons 19.8 and 19.10).
--
-- Two roles, two jobs:
--   stockroom_owner = the owner role. It owns the tables and runs these
--                     migrations. It was made in the Neon console, so it is in
--                     neon_superuser and has BYPASSRLS: fine for migrations,
--                     never for the Worker.
--   stockroom_app   = the connector role. Hyperdrive logs in as this role. It can
--                     read and write business rows, but it can't change the
--                     schema, and it has NO BYPASSRLS, so row-level security
--                     (added in a later migration) applies to every query it runs.
--
-- Why a SQL migration and not the Neon console: a role made in the console or
-- the API joins neon_superuser and gets BYPASSRLS, which skips every policy.
-- A role made with CREATE ROLE gets neither.
--
-- No password here: a migration is committed to a public repo. The password is
-- set once per branch outside git (see NOTES.md), then reset through the Neon
-- API so it never sits in the database's statement history.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
END
$$;

-- If the role already existed, make it safe or stop. (Only a superuser may
-- change SUPERUSER, so check it here rather than ALTER it.)
ALTER ROLE stockroom_app LOGIN NOCREATEDB NOCREATEROLE NOINHERIT;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app'
             AND (rolsuper OR rolbypassrls OR rolreplication)) THEN
    RAISE EXCEPTION 'stockroom_app must not be SUPERUSER, BYPASSRLS or REPLICATION';
  END IF;
END
$$;

-- Connect to this database (whatever it is called on this branch).
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_app', current_database());
END
$$;

-- No schema changes: nobody but the owner may create objects in these schemas.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app;

-- The five business tables: read and write rows, nothing else. No TRUNCATE
-- (row-level security doesn't apply to it), no REFERENCES, no TRIGGER, and
-- no right to ALTER or DROP, which only the owner has.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items
  TO stockroom_app;

-- compare_designs reads the step 5 "before" spreadsheet: read-only, one table.
-- It is shared demo data with no org_id and no customer's real rows.
REVOKE CREATE ON SCHEMA staging FROM PUBLIC;
GRANT USAGE ON SCHEMA staging TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;

-- schema_migrations is the owner's bookkeeping: the connector gets nothing.
REVOKE ALL ON schema_migrations FROM stockroom_app;
