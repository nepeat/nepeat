-- Everything gets a long random ID, which replaces the key and everything that refers to it. SQLite never runs two
-- versions at once, so it does this in place, and nothing of the old key is left but `old_code`.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE new_ids (code TEXT PRIMARY KEY NOT NULL, id TEXT NOT NULL);
INSERT INTO new_ids SELECT code, new_thing_id() FROM things;

ALTER TABLE things ADD COLUMN old_code TEXT;
UPDATE things SET
  old_code = code,
  code = (SELECT n.id FROM new_ids n WHERE n.code = things.code),
  parent = (SELECT n.id FROM new_ids n WHERE n.code = things.parent);
UPDATE files SET thing = (SELECT n.id FROM new_ids n WHERE n.code = thing);
UPDATE events SET
  thing = (SELECT n.id FROM new_ids n WHERE n.code = thing),
  from_place = (SELECT n.id FROM new_ids n WHERE n.code = from_place),
  to_place = (SELECT n.id FROM new_ids n WHERE n.code = to_place);
UPDATE identifiers SET thing = (SELECT n.id FROM new_ids n WHERE n.code = thing);
UPDATE arrivals SET thing = (SELECT n.id FROM new_ids n WHERE n.code = thing);
UPDATE print_jobs SET thing = (SELECT n.id FROM new_ids n WHERE n.code = thing);
DROP TABLE new_ids;

ALTER TABLE things RENAME COLUMN code TO id;
ALTER TABLE things RENAME COLUMN parent TO parent_id;
ALTER TABLE files RENAME COLUMN thing TO thing_id;
ALTER TABLE events RENAME COLUMN thing TO thing_id;
ALTER TABLE events RENAME COLUMN from_place TO from_id;
ALTER TABLE events RENAME COLUMN to_place TO to_id;
ALTER TABLE identifiers RENAME COLUMN thing TO thing_id;
ALTER TABLE arrivals RENAME COLUMN thing TO thing_id;
ALTER TABLE print_jobs RENAME COLUMN thing TO thing_id;

-- People see the first six characters, so those are never given out twice.
CREATE UNIQUE INDEX idx_things_short_id ON things(substr(id, 1, 6));
CREATE UNIQUE INDEX idx_things_old_code ON things(old_code);
