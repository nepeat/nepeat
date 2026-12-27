CREATE TABLE product_lookups (
  question      TEXT PRIMARY KEY,
  answers       TEXT,
  synthesis     TEXT,
  pending_until BIGINT NOT NULL DEFAULT 0,
  updated_at    BIGINT NOT NULL
);

CREATE TABLE lookup_calls (
  source    TEXT NOT NULL,
  called_at BIGINT NOT NULL,
  PRIMARY KEY (source, called_at)
);
