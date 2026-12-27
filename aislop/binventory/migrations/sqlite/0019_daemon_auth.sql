ALTER TABLE print_daemons ADD COLUMN public_key TEXT;
ALTER TABLE print_daemons ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'key'
  CHECK ((auth_method = 'key' AND public_key IS NULL) OR
         (auth_method = 'paired' AND key_hash IS NULL));
CREATE UNIQUE INDEX idx_print_daemons_name ON print_daemons(lower(name));
CREATE UNIQUE INDEX idx_print_daemons_key ON print_daemons(public_key);

CREATE TABLE daemon_pairings (
  code_hash  TEXT PRIMARY KEY,
  public_key TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_daemon_pairings_expiry ON daemon_pairings(expires_at);

CREATE TABLE daemon_challenges (
  nonce_hash TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_daemon_challenges_expiry ON daemon_challenges(expires_at);

CREATE TABLE daemon_tokens (
  token_hash TEXT PRIMARY KEY,
  daemon_id  INTEGER NOT NULL REFERENCES print_daemons(id),
  public_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_daemon_tokens_expiry ON daemon_tokens(expires_at);

CREATE TABLE daemon_proofs (
  proof_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_daemon_proofs_expiry ON daemon_proofs(expires_at);

CREATE TABLE daemon_limits (
  action   TEXT PRIMARY KEY,
  reset_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);
