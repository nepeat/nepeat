CREATE TABLE suggestions (
  id         TEXT COLLATE pg_c_utf8 PRIMARY KEY NOT NULL,
  thing_id   TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES things(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  value      TEXT NOT NULL,
  source     TEXT NOT NULL,
  reason     TEXT,
  photo_id   TEXT COLLATE pg_c_utf8 REFERENCES files(id) ON DELETE SET NULL,
  box        TEXT,
  created_at BIGINT NOT NULL,
  skipped_at BIGINT
);
CREATE UNIQUE INDEX suggestions_open ON suggestions(thing_id, kind) WHERE skipped_at IS NULL;
CREATE UNIQUE INDEX suggestions_muted ON suggestions(thing_id, kind, value) WHERE skipped_at IS NOT NULL;
CREATE INDEX suggestions_photo ON suggestions(photo_id) WHERE photo_id IS NOT NULL;
