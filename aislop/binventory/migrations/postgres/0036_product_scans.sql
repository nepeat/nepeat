CREATE TABLE product_scans (
  product    BIGINT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  scan_id    TEXT COLLATE pg_c_utf8 NOT NULL UNIQUE,
  scan_size  BIGINT NOT NULL,
  still_id   TEXT COLLATE pg_c_utf8 NOT NULL UNIQUE,
  still_size BIGINT NOT NULL,
  width      DOUBLE PRECISION NOT NULL,
  height     DOUBLE PRECISION NOT NULL,
  depth      DOUBLE PRECISION NOT NULL,
  credit     TEXT COLLATE pg_c_utf8 NOT NULL,
  created_at BIGINT NOT NULL,
  CHECK (scan_id <> still_id)
);
