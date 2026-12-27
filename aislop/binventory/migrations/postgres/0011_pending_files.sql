CREATE TABLE pending_files (
  id         TEXT COLLATE pg_c_utf8 PRIMARY KEY,
  operation  TEXT NOT NULL CHECK (operation IN ('upload', 'remove', 'check')),
  started_at BIGINT NOT NULL
);
