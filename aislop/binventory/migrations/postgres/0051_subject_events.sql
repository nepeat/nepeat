CREATE TABLE subject_events (
  id          BIGINT PRIMARY KEY,
  after_event BIGINT NOT NULL,
  at          BIGINT NOT NULL,
  actor       BIGINT NOT NULL REFERENCES users(id),
  assistant   TEXT,
  subject     TEXT NOT NULL,
  subject_id  BIGINT NOT NULL,
  detail      TEXT NOT NULL
);
CREATE INDEX subject_events_by_subject ON subject_events(subject, subject_id, id);
CREATE INDEX subject_events_by_event ON subject_events(after_event, id);
