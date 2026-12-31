CREATE TABLE household_tags (
  id       TEXT COLLATE pg_c_utf8 PRIMARY KEY NOT NULL,
  name     TEXT COLLATE pg_c_utf8 NOT NULL,
  name_key TEXT COLLATE pg_c_utf8 NOT NULL UNIQUE
);

CREATE TABLE thing_tags (
  thing_id TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES things(id) ON DELETE CASCADE,
  tag_id   TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES household_tags(id) ON DELETE CASCADE,
  PRIMARY KEY (thing_id, tag_id)
);
CREATE INDEX thing_tags_by_tag ON thing_tags(tag_id, thing_id);
