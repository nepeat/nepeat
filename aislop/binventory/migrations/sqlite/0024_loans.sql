CREATE TABLE loan_items (
  thing_id       TEXT NOT NULL PRIMARY KEY REFERENCES things(id),
  loan_event     INTEGER NOT NULL REFERENCES events(id),
  remaining      INTEGER CHECK (remaining > 0),
  prior_state    TEXT NOT NULL,
  prior_misses   INTEGER NOT NULL,
  prior_seen_at  INTEGER NOT NULL
);
CREATE INDEX idx_loan_items_event ON loan_items(loan_event);
CREATE INDEX idx_events_lent ON events(id) WHERE type = 'lent';
