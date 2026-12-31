CREATE TABLE household_tags (
  id       TEXT PRIMARY KEY NOT NULL,
  name     TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE
);

CREATE TABLE thing_tags (
  thing_id TEXT NOT NULL REFERENCES things(id) ON DELETE CASCADE,
  tag_id   TEXT NOT NULL REFERENCES household_tags(id) ON DELETE CASCADE,
  PRIMARY KEY (thing_id, tag_id)
);
CREATE INDEX thing_tags_by_tag ON thing_tags(tag_id, thing_id);
