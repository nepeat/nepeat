CREATE TABLE saved_requests (
  actor       INTEGER NOT NULL REFERENCES users(id),
  request_id  TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result      TEXT NOT NULL,
  PRIMARY KEY (actor, request_id)
);
