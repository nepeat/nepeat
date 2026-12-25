CREATE TABLE print_computers (
  id           TEXT PRIMARY KEY,
  name         TEXT COLLATE pg_c_utf8 NOT NULL,
  connection   TEXT,
  problem      TEXT,
  last_seen_at BIGINT NOT NULL
);

CREATE TABLE print_jobs (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request    TEXT NOT NULL UNIQUE,
  thing      TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES things(code),
  length     INTEGER NOT NULL,
  picture    TEXT NOT NULL,
  sent_by    BIGINT NOT NULL REFERENCES users(id),
  state      TEXT NOT NULL DEFAULT 'waiting'
             CHECK (state IN ('waiting', 'printing', 'printed', 'failed', 'unclear', 'cancelled')),
  problem    TEXT,
  attempt    INTEGER NOT NULL DEFAULT 1,
  computer   TEXT REFERENCES print_computers(id),
  page       TEXT,
  created_at BIGINT NOT NULL,
  asked_at   BIGINT NOT NULL,
  changed_at BIGINT NOT NULL
);
CREATE INDEX idx_print_jobs_state ON print_jobs(state);
