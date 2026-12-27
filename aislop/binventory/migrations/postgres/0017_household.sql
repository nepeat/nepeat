CREATE TABLE invites (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code_hash   TEXT NOT NULL UNIQUE,
  created_by  BIGINT NOT NULL REFERENCES users(id),
  expires_at  BIGINT NOT NULL,
  canceled_at BIGINT,
  accepted_by BIGINT UNIQUE REFERENCES users(id),
  removed_at  BIGINT,
  CHECK (accepted_by IS NULL OR canceled_at IS NULL),
  CHECK (removed_at IS NULL OR accepted_by IS NOT NULL),
  CHECK (accepted_by <> created_by)
);

CREATE TABLE invalid_invite_codes (
  normalized TEXT PRIMARY KEY,
  code       TEXT NOT NULL CHECK (length(code) <= 120),
  attempts   BIGINT NOT NULL DEFAULT 1,
  first_at   BIGINT NOT NULL,
  last_at    BIGINT NOT NULL
);
CREATE INDEX idx_invalid_invite_codes_eviction ON invalid_invite_codes(attempts, last_at);
