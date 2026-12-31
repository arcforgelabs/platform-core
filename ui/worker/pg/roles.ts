// The roles SQL as a module, so the Worker bundle stays one file (tofu
// uploads only index.js). Plain SQL in the template: no backtick, no ${.
export default /* sql */ `
-- Console roles on PlanetScale Postgres (#1909). Run before schema.ts, as
-- the PlanetScale default role, by the runner API's pg/setup (pg/setup.ts).
-- It can run again: it makes only what is missing. The login passwords are
-- never in this file: pg/setup sets them from the Worker's secrets.
--
-- Two logins per scope, slots a and b (tofu/console console_pg_slot), so a
-- password changes with no outage. Each has NOINHERIT and is a member of
-- one scope role only: it holds no table rights until db.ts sets that role
-- in the transaction, and an app login can never become console_system.
-- Time limits stop a slow query or an open transaction from holding locks
-- or a connection.
--
-- Limit: row-level security here stops a query that forgets its account
-- filter. SQL injected into an app statement could still change
-- app.account_id; parameters (never string-built SQL) are the guard there.

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['console_owner', 'console_app', 'console_system'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['console_app_login_a', 'console_app_login_b',
                           'console_system_login_a', 'console_system_login_b'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I LOGIN NOINHERIT', r);
    END IF;
    EXECUTE format('GRANT %I TO %I',
      CASE WHEN r LIKE 'console_app_%' THEN 'console_app' ELSE 'console_system' END, r);
    EXECUTE format('ALTER ROLE %I SET search_path = console', r);
    EXECUTE format('ALTER ROLE %I SET statement_timeout = %L', r,
      CASE WHEN r LIKE 'console_app_%' THEN '10s' ELSE '30s' END);
    EXECUTE format('ALTER ROLE %I SET lock_timeout = %L', r, '5s');
    EXECUTE format('ALTER ROLE %I SET idle_in_transaction_session_timeout = %L', r, '15s');
  END LOOP;
END $$;
-- The owner's rows are filtered like the app's (FORCE ROW LEVEL SECURITY),
-- except through console_system.
GRANT console_system TO console_owner;
-- The setup role runs schema.ts as the owner (SET ROLE console_owner).
GRANT console_owner TO CURRENT_USER;
CREATE SCHEMA IF NOT EXISTS console AUTHORIZATION console_owner;
-- The schema version (pg/migrations.ts), outside console so the parity
-- test still sees only D1's tables. The logins never read it.
CREATE SCHEMA IF NOT EXISTS console_meta AUTHORIZATION console_owner;
REVOKE ALL ON SCHEMA console_meta FROM PUBLIC;
-- No login makes tables or temporary tables outside console. Only the
-- owner can take a PUBLIC right away: where the setup role is not the
-- owner, pg/setup reports what is still open.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'public'
              AND pg_has_role(current_user, nspowner, 'USAGE')) THEN
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
  END IF;
END $$;
-- TEMPORARY ON DATABASE: pg/setup, as its own statement.
`
