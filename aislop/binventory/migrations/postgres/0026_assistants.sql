CREATE TABLE assistant_tokens (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  login_id     BIGINT NOT NULL REFERENCES logins(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  access       TEXT NOT NULL CHECK (access IN ('look', 'change')),
  created_at   BIGINT NOT NULL,
  expires_at   BIGINT NOT NULL,
  last_used_at BIGINT,
  revoked_at   BIGINT,
  window_start BIGINT NOT NULL DEFAULT 0,
  calls        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_assistant_login ON assistant_tokens(login_id);

CREATE TABLE assistant_uploads (
  handle     TEXT PRIMARY KEY,
  token_id   BIGINT NOT NULL REFERENCES assistant_tokens(id) ON DELETE CASCADE,
  put_hash   TEXT NOT NULL UNIQUE,
  expires_at BIGINT NOT NULL,
  file_id    TEXT UNIQUE REFERENCES pending_files(id) ON DELETE CASCADE,
  size       INTEGER
);
CREATE INDEX idx_assistant_expiry ON assistant_uploads(expires_at);

ALTER TABLE events ADD COLUMN assistant TEXT;
