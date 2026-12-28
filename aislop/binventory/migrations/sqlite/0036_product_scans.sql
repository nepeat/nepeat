CREATE TABLE product_scans (
  product    INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  scan_id    TEXT NOT NULL UNIQUE,
  scan_size  INTEGER NOT NULL,
  still_id   TEXT NOT NULL UNIQUE,
  still_size INTEGER NOT NULL,
  width      REAL NOT NULL,
  height     REAL NOT NULL,
  depth      REAL NOT NULL,
  credit     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (scan_id <> still_id)
);
