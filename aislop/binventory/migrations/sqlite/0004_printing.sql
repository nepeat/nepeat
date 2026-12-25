CREATE TABLE print_computers (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  connection   TEXT,
  problem      TEXT,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE print_jobs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  request    TEXT NOT NULL UNIQUE,
  thing      TEXT NOT NULL REFERENCES things(code),
  length     INTEGER NOT NULL,
  picture    TEXT NOT NULL,
  sent_by    INTEGER NOT NULL REFERENCES users(id),
  state      TEXT NOT NULL DEFAULT 'waiting'
             CHECK (state IN ('waiting', 'printing', 'printed', 'failed', 'unclear', 'cancelled')),
  problem    TEXT,
  attempt    INTEGER NOT NULL DEFAULT 1,
  computer   TEXT REFERENCES print_computers(id),
  page       TEXT,
  created_at INTEGER NOT NULL,
  asked_at   INTEGER NOT NULL,
  changed_at INTEGER NOT NULL
);
CREATE INDEX idx_print_jobs_state ON print_jobs(state);
