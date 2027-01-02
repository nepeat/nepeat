-- A household's own way to sign in. A row means that the site's admin allows one; it has no provider before an owner sets it.
CREATE TABLE household_sign_in (
  household_id    BIGINT PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
  -- Random, and the only way to find the household's button.
  address         TEXT UNIQUE,
  name            TEXT,
  issuer          TEXT,
  client_id       TEXT,
  -- Only readable with a key that is not in the database.
  sealed_secret   TEXT,
  revision        BIGINT NOT NULL DEFAULT 0,
  -- The revision with which a whole sign-in has worked.
  tested_revision BIGINT,
  enabled_at      BIGINT,
  changed_by      BIGINT REFERENCES users(id) ON DELETE SET NULL
);
INSERT INTO household_sign_in (household_id) SELECT id FROM households WHERE id = 1;

-- A login of a household's own provider opens that household and nothing else. Empty for the providers of the site.
ALTER TABLE logins ADD COLUMN only_household_id BIGINT REFERENCES households(id) ON DELETE CASCADE;
CREATE INDEX idx_logins_household ON logins(only_household_id) WHERE only_household_id IS NOT NULL;
