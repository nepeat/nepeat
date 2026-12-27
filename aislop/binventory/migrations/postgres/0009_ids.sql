-- Everything gets a long random ID, and what belongs to a thing refers to that. People see its first six characters, so
-- those are never given out twice. `code` was the key before, and is a plain way to find a thing from now on.
--
-- The version before this one still writes `code` and the columns that refer to it. They stay, and the triggers at the
-- end keep both sides the same, whichever version writes. Nothing else may use the old columns.

CREATE FUNCTION new_thing_id() RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
  made TEXT;
  start TEXT;
BEGIN
  LOOP
    -- Two bytes of a UUID are not all random. Bytes from 248 on are left out, so that every character is as likely.
    SELECT left(string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + byte % 31, 1), ''), 26) INTO made
    FROM (
      SELECT get_byte(bytes, n) AS byte
      FROM (SELECT uuid_send(gen_random_uuid()) AS bytes FROM generate_series(1, 4)) AS uuids, generate_series(0, 15) AS n
      WHERE n NOT IN (6, 8)
    ) AS random
    WHERE byte < 248;
    start := left(made, 6);
    -- Never a word, a number, or an old short code such as b23456.
    EXIT WHEN length(made) = 26 AND start ~ '[a-z]' AND start ~ '[2-9]' AND start !~ '^b[2-9]+$'
      AND NOT EXISTS (SELECT 1 FROM things WHERE substr(id, 1, 6) = start);
  END LOOP;
  RETURN made;
END $$;

ALTER TABLE things
  ADD COLUMN id TEXT COLLATE pg_c_utf8,
  ADD COLUMN old_code TEXT COLLATE pg_c_utf8,
  ADD COLUMN parent_id TEXT COLLATE pg_c_utf8;
CREATE UNIQUE INDEX idx_things_short_id ON things(substr(id, 1, 6));
CREATE UNIQUE INDEX idx_things_old_code ON things(old_code);
CREATE INDEX idx_things_parent_id ON things(parent_id);
UPDATE things SET id = new_thing_id(), old_code = code;
UPDATE things SET parent_id = p.id FROM things p WHERE p.code = things.parent;
ALTER TABLE things
  ALTER COLUMN id SET DEFAULT new_thing_id(),
  ALTER COLUMN id SET NOT NULL,
  ADD UNIQUE (id),
  ADD FOREIGN KEY (parent_id) REFERENCES things(id);

ALTER TABLE files ADD COLUMN thing_id TEXT COLLATE pg_c_utf8 REFERENCES things(id);
UPDATE files SET thing_id = t.id FROM things t WHERE t.code = thing;
ALTER TABLE files ALTER COLUMN thing_id SET NOT NULL;
CREATE INDEX idx_files_thing_id ON files(thing_id);

ALTER TABLE events
  ADD COLUMN thing_id TEXT COLLATE pg_c_utf8 REFERENCES things(id),
  ADD COLUMN from_id TEXT COLLATE pg_c_utf8 REFERENCES things(id),
  ADD COLUMN to_id TEXT COLLATE pg_c_utf8 REFERENCES things(id);
UPDATE events SET
  thing_id = (SELECT t.id FROM things t WHERE t.code = thing),
  from_id = (SELECT t.id FROM things t WHERE t.code = from_place),
  to_id = (SELECT t.id FROM things t WHERE t.code = to_place);
ALTER TABLE events ALTER COLUMN thing_id SET NOT NULL;
CREATE INDEX idx_events_thing_id ON events(thing_id);
CREATE INDEX idx_events_from_id ON events(from_id);
CREATE INDEX idx_events_to_id ON events(to_id);

ALTER TABLE identifiers ADD COLUMN thing_id TEXT COLLATE pg_c_utf8 REFERENCES things(id);
UPDATE identifiers SET thing_id = t.id FROM things t WHERE t.code = thing;
ALTER TABLE identifiers ALTER COLUMN thing_id SET NOT NULL, ADD UNIQUE (thing_id, plain);

ALTER TABLE arrivals ADD COLUMN thing_id TEXT COLLATE pg_c_utf8 REFERENCES things(id);
UPDATE arrivals SET thing_id = t.id FROM things t WHERE t.code = thing;
ALTER TABLE arrivals ALTER COLUMN thing_id SET NOT NULL;
CREATE INDEX idx_arrivals_thing_id ON arrivals(thing_id);

ALTER TABLE print_jobs ADD COLUMN thing_id TEXT COLLATE pg_c_utf8 REFERENCES things(id);
UPDATE print_jobs SET thing_id = t.id FROM things t WHERE t.code = thing;
ALTER TABLE print_jobs ALTER COLUMN thing_id SET NOT NULL;

CREATE FUNCTION thing_id_of(TEXT) RETURNS TEXT LANGUAGE sql STABLE AS 'SELECT id FROM things WHERE code = $1';
CREATE FUNCTION thing_code_of(TEXT) RETURNS TEXT LANGUAGE sql STABLE AS 'SELECT code FROM things WHERE id = $1';

CREATE FUNCTION keep_old_key() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  prefix TEXT := CASE WHEN NEW.type IN ('location', 'bin') THEN 'BIN-' ELSE 'ITM-' END;
  number TEXT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.parent IS DISTINCT FROM OLD.parent THEN NEW.parent_id := thing_id_of(NEW.parent);
    ELSE NEW.parent := thing_code_of(NEW.parent_id);
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.code IS NULL THEN
    -- The version before this one needs a running number. This thing has no `old_code`, so nobody gets to see it.
    number := (SELECT COUNT(*) + 1 FROM things WHERE substr(code, 1, 4) = prefix);
    NEW.code := prefix || lpad(number, greatest(length(number), CASE prefix WHEN 'BIN-' THEN 3 ELSE 4 END), '0');
  ELSE
    NEW.old_code := NEW.code;
  END IF;
  NEW.parent_id := COALESCE(NEW.parent_id, thing_id_of(NEW.parent));
  NEW.parent := COALESCE(NEW.parent, thing_code_of(NEW.parent_id));
  RETURN NEW;
END $$;
CREATE TRIGGER keep_old_key BEFORE INSERT OR UPDATE OF parent, parent_id ON things
  FOR EACH ROW EXECUTE FUNCTION keep_old_key();

CREATE FUNCTION keep_old_reference() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.thing_id := COALESCE(NEW.thing_id, thing_id_of(NEW.thing));
  NEW.thing := COALESCE(NEW.thing, thing_code_of(NEW.thing_id));
  RETURN NEW;
END $$;
CREATE TRIGGER keep_old_reference BEFORE INSERT ON files FOR EACH ROW EXECUTE FUNCTION keep_old_reference();
CREATE TRIGGER keep_old_reference BEFORE INSERT ON events FOR EACH ROW EXECUTE FUNCTION keep_old_reference();
CREATE TRIGGER keep_old_reference BEFORE INSERT ON identifiers FOR EACH ROW EXECUTE FUNCTION keep_old_reference();
CREATE TRIGGER keep_old_reference BEFORE INSERT ON arrivals FOR EACH ROW EXECUTE FUNCTION keep_old_reference();
CREATE TRIGGER keep_old_reference BEFORE INSERT ON print_jobs FOR EACH ROW EXECUTE FUNCTION keep_old_reference();

CREATE FUNCTION keep_old_places() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.from_id := COALESCE(NEW.from_id, thing_id_of(NEW.from_place));
  NEW.from_place := COALESCE(NEW.from_place, thing_code_of(NEW.from_id));
  NEW.to_id := COALESCE(NEW.to_id, thing_id_of(NEW.to_place));
  NEW.to_place := COALESCE(NEW.to_place, thing_code_of(NEW.to_id));
  RETURN NEW;
END $$;
CREATE TRIGGER keep_old_places BEFORE INSERT ON events FOR EACH ROW EXECUTE FUNCTION keep_old_places();
