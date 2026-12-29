CREATE TABLE suggestions (
  id         TEXT PRIMARY KEY NOT NULL,
  thing_id   TEXT NOT NULL REFERENCES things(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  value      TEXT NOT NULL,
  source     TEXT NOT NULL,
  reason     TEXT,
  photo_id   TEXT REFERENCES files(id) ON DELETE SET NULL,
  box        TEXT,
  created_at INTEGER NOT NULL,
  skipped_at INTEGER
);
CREATE UNIQUE INDEX suggestions_open ON suggestions(thing_id, kind) WHERE skipped_at IS NULL;
CREATE UNIQUE INDEX suggestions_muted ON suggestions(thing_id, kind, value) WHERE skipped_at IS NOT NULL;
CREATE INDEX suggestions_photo ON suggestions(photo_id) WHERE photo_id IS NOT NULL;
