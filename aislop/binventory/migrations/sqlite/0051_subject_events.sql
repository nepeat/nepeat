CREATE TABLE subject_events (
  id          INTEGER PRIMARY KEY,
  after_event INTEGER NOT NULL,
  at          INTEGER NOT NULL,
  actor       INTEGER NOT NULL REFERENCES users(id),
  assistant   TEXT,
  subject     TEXT NOT NULL,
  subject_id  INTEGER NOT NULL,
  detail      TEXT NOT NULL
);
CREATE INDEX subject_events_by_subject ON subject_events(subject, subject_id, id);
CREATE INDEX subject_events_by_event ON subject_events(after_event, id);
