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
  normalized TEXT PRIMARY KEY,
  code       TEXT NOT NULL CHECK (length(code) <= 120),
  attempts   INTEGER NOT NULL DEFAULT 1,
  first_at   INTEGER NOT NULL,
  last_at    INTEGER NOT NULL
);
CREATE INDEX idx_invalid_invite_codes_eviction ON invalid_invite_codes(attempts, last_at);
