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
  id         INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 1000000),
  code       TEXT NOT NULL CHECK (code ~ '^[A-Za-z0-9]{1,9}$'),
  attempts   BIGINT NOT NULL DEFAULT 1,
  over_limit BIGINT NOT NULL DEFAULT 0,
  first_at   BIGINT NOT NULL,
  last_at    BIGINT NOT NULL
);
CREATE UNIQUE INDEX idx_invalid_invite_code ON invalid_invite_codes(lower(code));
CREATE INDEX idx_invalid_invite_recent ON invalid_invite_codes(last_at, id);
