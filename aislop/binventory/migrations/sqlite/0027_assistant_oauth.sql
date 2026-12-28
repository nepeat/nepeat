CREATE TABLE assistant_clients (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  redirects     TEXT NOT NULL,
  auth_method   TEXT NOT NULL,
  secret_hash   TEXT,
  registered_by TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_assistant_registrations ON assistant_clients(registered_by, created_at);

CREATE TABLE assistant_authorizations (
  digest       TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  client_id    TEXT NOT NULL REFERENCES assistant_clients(id) ON DELETE CASCADE,
  resource     TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge    TEXT NOT NULL,
  state        TEXT,
  name         TEXT,
  access       TEXT CHECK (access IN ('look', 'change')),
  expires_at   INTEGER NOT NULL
);
CREATE INDEX idx_assistant_authorization_expiry ON assistant_authorizations(expires_at);

ALTER TABLE assistant_tokens ADD COLUMN client_id TEXT REFERENCES assistant_clients(id) ON DELETE SET NULL;
ALTER TABLE assistant_tokens ADD COLUMN resource TEXT;
CREATE INDEX idx_assistant_client ON assistant_tokens(client_id);

CREATE TABLE assistant_credentials (
  access_hash  TEXT PRIMARY KEY,
  expires_at   INTEGER NOT NULL,
  token_id     INTEGER NOT NULL REFERENCES assistant_tokens(id) ON DELETE CASCADE,
  refresh_hash TEXT NOT NULL UNIQUE,
  rotated_at   INTEGER,
  retry        TEXT
);
CREATE INDEX idx_assistant_credentials ON assistant_credentials(token_id);
