CREATE TABLE scripts (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  name    TEXT NOT NULL,
  source  TEXT NOT NULL,
  sample  TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);
CREATE UNIQUE INDEX idx_scripts_name ON scripts(lower(name));
