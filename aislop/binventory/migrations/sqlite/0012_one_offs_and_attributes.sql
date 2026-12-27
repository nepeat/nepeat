ALTER TABLE things ADD COLUMN one_off_kind TEXT;

CREATE TABLE attributes (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  type     TEXT NOT NULL CHECK (type IN ('boolean', 'text', 'number', 'date'))
);

INSERT INTO attributes (name, name_key, type) VALUES ('Scanned', 'scanned', 'boolean');

CREATE TABLE thing_attributes (
  thing_id     TEXT NOT NULL REFERENCES things(id),
  attribute_id INTEGER NOT NULL REFERENCES attributes(id) ON DELETE CASCADE,
  value        TEXT NOT NULL,
  PRIMARY KEY (thing_id, attribute_id)
);
CREATE INDEX idx_thing_attributes_attribute ON thing_attributes(attribute_id);
