ALTER TABLE things ADD COLUMN one_off_kind TEXT COLLATE pg_c_utf8;

CREATE TABLE attributes (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name     TEXT COLLATE pg_c_utf8 NOT NULL,
  name_key TEXT COLLATE pg_c_utf8 NOT NULL UNIQUE,
  type     TEXT NOT NULL CHECK (type IN ('boolean', 'text', 'number', 'date'))
);

INSERT INTO attributes (name, name_key, type) VALUES ('Scanned', 'scanned', 'boolean');

CREATE TABLE thing_attributes (
  thing_id     TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES things(id),
  attribute_id BIGINT NOT NULL REFERENCES attributes(id) ON DELETE CASCADE,
  value        TEXT COLLATE pg_c_utf8 NOT NULL,
  PRIMARY KEY (thing_id, attribute_id)
);
CREATE INDEX idx_thing_attributes_attribute ON thing_attributes(attribute_id);
