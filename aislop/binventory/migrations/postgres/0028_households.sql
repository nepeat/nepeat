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

CREATE TEMP TABLE before_move (relation regclass, records bigint, checksum text) ON COMMIT DROP;
CREATE FUNCTION pg_temp.fingerprint(t regclass, OUT records bigint, OUT checksum text) LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('SELECT count(*), md5(string_agg(digest, '''' ORDER BY digest))
                  FROM (SELECT md5((to_jsonb(r) - ''household_id'')::text) AS digest FROM %s r) rows', t)
    INTO records, checksum;
END $$;
INSERT INTO before_move
SELECT t.oid, f.* FROM pg_class t CROSS JOIN LATERAL pg_temp.fingerprint(t.oid) f
WHERE t.relnamespace = 'public'::regnamespace AND t.relkind = 'r';

CREATE TABLE households (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       TEXT COLLATE pg_c_utf8 NOT NULL,
  created_at BIGINT NOT NULL,
  closed_at  BIGINT
);
INSERT INTO households (name, created_at) VALUES ('Home', COALESCE((SELECT MIN(created_at) FROM users), 0));

CREATE TABLE members (
  household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  joined_at    BIGINT NOT NULL,
  printer_id   BIGINT,
  PRIMARY KEY (household_id, user_id)
);
CREATE INDEX idx_members_user ON members(user_id);
INSERT INTO members (household_id, user_id, role, joined_at, printer_id)
SELECT 1, u.id, CASE WHEN i.id IS NULL THEN 'owner' ELSE 'member' END, u.created_at, u.last_printer_id
FROM users u LEFT JOIN invites i ON i.accepted_by = u.id WHERE i.removed_at IS NULL;

CREATE TABLE codes (
  short_id     TEXT COLLATE pg_c_utf8 PRIMARY KEY,
  household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE
);
INSERT INTO codes SELECT substr(id, 1, 6), 1 FROM things;

ALTER TABLE invites ADD COLUMN household_id BIGINT NOT NULL DEFAULT 1 REFERENCES households(id) ON DELETE CASCADE;
ALTER TABLE invites DROP CONSTRAINT invites_accepted_by_key;
CREATE UNIQUE INDEX idx_invites_accepted ON invites(household_id, accepted_by) WHERE removed_at IS NULL;
ALTER TABLE print_daemons ADD COLUMN household_id BIGINT NOT NULL DEFAULT 1 REFERENCES households(id) ON DELETE CASCADE;
DROP INDEX idx_print_daemons_name;
CREATE UNIQUE INDEX idx_print_daemons_name ON print_daemons(household_id, lower(name));
ALTER TABLE assistant_tokens ADD COLUMN household_id BIGINT NOT NULL DEFAULT 1 REFERENCES households(id) ON DELETE CASCADE;
ALTER TABLE assistant_authorizations ADD COLUMN household_id BIGINT NOT NULL DEFAULT 1 REFERENCES households(id) ON DELETE CASCADE;

CREATE FUNCTION first_owner() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id <> NEW.id) THEN
    INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, NEW.id, 'owner', NEW.created_at);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER first_owner AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION first_owner();

CREATE FUNCTION keep_member() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.accepted_by IS NOT NULL THEN
    IF NEW.removed_at IS NULL THEN
      INSERT INTO members (household_id, user_id, role, joined_at)
        SELECT NEW.household_id, id, 'member', created_at FROM users WHERE id = NEW.accepted_by
        ON CONFLICT (household_id, user_id) DO UPDATE SET role = 'member';
    ELSE
      DELETE FROM members WHERE household_id = NEW.household_id AND user_id = NEW.accepted_by;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_member AFTER INSERT OR UPDATE OF accepted_by, removed_at ON invites
  FOR EACH ROW EXECUTE FUNCTION keep_member();

CREATE FUNCTION keep_printer() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE members SET printer_id = NEW.last_printer_id WHERE household_id = 1 AND user_id = NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_printer AFTER UPDATE OF last_printer_id ON users FOR EACH ROW EXECUTE FUNCTION keep_printer();

CREATE FUNCTION keep_code() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.codes (short_id, household_id) VALUES (substr(NEW.id, 1, 6), TG_ARGV[0]::BIGINT);
  RETURN NEW;
END $$;
CREATE TRIGGER keep_code AFTER INSERT ON things FOR EACH ROW EXECUTE FUNCTION keep_code('1');

DO $$
DECLARE
  each TEXT;
BEGIN
  EXECUTE format('CREATE SCHEMA %I', current_user);
  FOREACH each IN ARRAY ARRAY['migrations', 'things', 'files', 'events', 'identifiers', 'factory_logins', 'attributes', 'thing_attributes',
    'place_hints', 'pick_lists', 'pick_entries', 'pick_finishes', 'loan_items', 'thing_manuals', 'product_manuals', 'vendors',
    'products', 'part_numbers', 'scripts', 'print_computers', 'print_jobs', 'printers', 'orders', 'order_fees', 'order_lines',
    'order_files', 'arrivals', 'return_checks', 'saved_requests', 'pending_files', 'assistant_uploads'] LOOP
    EXECUTE format('ALTER TABLE public.%I SET SCHEMA %I', each, current_user);
  END LOOP;
  FOREACH each IN ARRAY ARRAY['new_thing_id()', 'thing_id_of(text)', 'thing_code_of(text)', 'keep_old_key()', 'keep_old_reference()',
    'keep_old_places()'] LOOP
    EXECUTE format('ALTER FUNCTION public.%s SET SCHEMA %I', each, current_user);
  END LOOP;
END $$;

DO $$
DECLARE
  changed regclass;
BEGIN
  SELECT b.relation INTO changed FROM before_move b CROSS JOIN LATERAL pg_temp.fingerprint(b.relation) f
    WHERE (b.records, b.checksum) IS DISTINCT FROM (f.records, f.checksum) LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION 'Contents changed while moving %', changed; END IF;
END $$;
DROP FUNCTION pg_temp.fingerprint(regclass);
