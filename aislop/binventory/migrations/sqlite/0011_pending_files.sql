CREATE TABLE pending_files (
  id         TEXT NOT NULL PRIMARY KEY,
  operation  TEXT NOT NULL CHECK (operation IN ('upload', 'remove', 'check')),
  started_at INTEGER NOT NULL
);
