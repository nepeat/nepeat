CREATE TABLE product_lookups (
  question      TEXT PRIMARY KEY NOT NULL,
  answers       TEXT,
  synthesis     TEXT,
  pending_until INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE lookup_calls (
  source    TEXT NOT NULL,
  called_at INTEGER NOT NULL,
  PRIMARY KEY (source, called_at)
);
