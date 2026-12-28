BEGIN;
SET LOCAL statement_timeout = '8s';
SELECT pg_advisory_xact_lock(20261225);
DO $$
DECLARE
  names TEXT;
BEGIN
  SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY tablename) INTO names
    FROM pg_tables WHERE schemaname = ANY (ARRAY['public', current_user::text]);
  LOOP
    BEGIN
      EXECUTE 'LOCK TABLE ' || names || ' IN ACCESS EXCLUSIVE MODE NOWAIT';
      EXIT;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.01);
    END;
  END LOOP;
END $$;

DO $$
DECLARE
  each TEXT;
BEGIN
  IF (SELECT count(*) FROM households) <> 1 OR NOT EXISTS (SELECT 1 FROM households WHERE id = 1) THEN RAISE EXCEPTION 'There is more than one household'; END IF;
  IF (SELECT name FROM migrations ORDER BY name DESC LIMIT 1) IS DISTINCT FROM '0028_households.sql' THEN
    RAISE EXCEPTION 'Expected migration 0028';
  END IF;
  FOR each IN SELECT tablename FROM pg_tables WHERE schemaname = current_user LOOP
    EXECUTE format('ALTER TABLE %I.%I SET SCHEMA public', current_user, each);
  END LOOP;
  FOR each IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = current_user::regnamespace LOOP
    EXECUTE format('ALTER FUNCTION %s SET SCHEMA public', each);
  END LOOP;
  EXECUTE format('DROP SCHEMA %I', current_user);
END $$;
DROP TRIGGER keep_printer ON users;
DROP FUNCTION keep_printer();
DROP TRIGGER keep_member ON invites;
DROP FUNCTION keep_member();
DROP TRIGGER first_owner ON users;
DROP FUNCTION first_owner();
DROP TRIGGER keep_code ON things;
DROP FUNCTION keep_code();
DROP TABLE codes;
ALTER TABLE invites DROP COLUMN household_id, ADD CONSTRAINT invites_accepted_by_key UNIQUE (accepted_by);
DROP INDEX idx_print_daemons_name;
ALTER TABLE print_daemons DROP COLUMN household_id;
CREATE UNIQUE INDEX idx_print_daemons_name ON print_daemons(lower(name));
ALTER TABLE assistant_tokens DROP COLUMN household_id;
ALTER TABLE assistant_authorizations DROP COLUMN household_id;
DROP TABLE members;
DROP TABLE households;
DELETE FROM migrations WHERE name = '0028_households.sql';
COMMIT;
