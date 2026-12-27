CREATE TABLE pick_lists (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  closed_at  INTEGER,
  revision   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE pick_entries (
  list_id    INTEGER NOT NULL REFERENCES pick_lists(id),
  thing_id   TEXT NOT NULL REFERENCES things(id),
  requested  INTEGER NOT NULL CHECK (requested > 0),
  gathered   INTEGER NOT NULL DEFAULT 0 CHECK (gathered BETWEEN 0 AND requested),
  marked_by  INTEGER REFERENCES users(id),
  marked_at  INTEGER,
  revision   INTEGER NOT NULL,
  PRIMARY KEY (list_id, thing_id),
  CHECK ((marked_by IS NULL) = (marked_at IS NULL)),
  CHECK (gathered = 0 OR marked_by IS NOT NULL)
);
CREATE INDEX idx_pick_entries_thing ON pick_entries(thing_id);

CREATE TABLE pick_finishes (
  list_id    INTEGER NOT NULL REFERENCES pick_lists(id),
  revision   INTEGER NOT NULL,
  actor      INTEGER NOT NULL REFERENCES users(id),
  at         INTEGER NOT NULL,
  summary    TEXT NOT NULL,
  receipt    TEXT NOT NULL,
  PRIMARY KEY (list_id, revision)
);
