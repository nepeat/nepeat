CREATE TABLE scripts (
  id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name    TEXT COLLATE pg_c_utf8 NOT NULL,
  source  TEXT NOT NULL,
  sample  TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);
CREATE UNIQUE INDEX idx_scripts_name ON scripts(lower(name));
