CREATE TABLE invites (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code_hash   TEXT NOT NULL UNIQUE,
  created_by  INTEGER NOT NULL REFERENCES users(id),
  expires_at  INTEGER NOT NULL,
  canceled_at INTEGER,
  accepted_by INTEGER UNIQUE REFERENCES users(id),
  removed_at  INTEGER,
  CHECK (accepted_by IS NULL OR canceled_at IS NULL),
  CHECK (removed_at IS NULL OR accepted_by IS NOT NULL),
  CHECK (accepted_by <> created_by)
);

CREATE TABLE invalid_invite_codes (
  id         INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 1000000),
  code       TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 9 AND code NOT GLOB '*[^A-Za-z0-9]*'),
  attempts   INTEGER NOT NULL DEFAULT 1,
  over_limit INTEGER NOT NULL DEFAULT 0,
  first_at   INTEGER NOT NULL,
  last_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_invalid_invite_code ON invalid_invite_codes(lower(code));
CREATE INDEX idx_invalid_invite_recent ON invalid_invite_codes(last_at, id);
