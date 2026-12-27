-- 0001: the role the Worker logs in as (book lessons 19.8 and 19.10).
--
--   slate_owner = owns the tables and runs these migrations. It was made
--                 through Neon, so it has BYPASSRLS: fine for migrations,
--                 never for the Worker.
--   slate_app   = the Worker, through Hyperdrive. It can't change the schema
--                 and has NO BYPASSRLS, so every policy applies to it.
--
-- Made with CREATE ROLE and not in the Neon console, because a role made there
-- joins neon_superuser, which skips every policy. No password here: this file
-- is public. `npm run db:app-password` sets one per branch.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slate_app') THEN
    CREATE ROLE slate_app
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'slate_app'
             AND (rolsuper OR rolbypassrls OR rolreplication OR rolcreaterole OR rolcreatedb)) THEN
    RAISE EXCEPTION 'slate_app has more power than it should';
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO slate_app', current_database());
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO slate_app;
REVOKE ALL ON schema_migrations FROM slate_app;
