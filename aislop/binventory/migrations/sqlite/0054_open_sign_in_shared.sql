-- Everybody whom a household's own provider lets in becomes a member, without an invite. Empty means no.
ALTER TABLE household_sign_in ADD COLUMN is_open INTEGER;
-- Groups in the claim `groups`. Without the first nobody gets in or stays, and who has the second when they join may change everything.
ALTER TABLE household_sign_in ADD COLUMN member_group TEXT;
ALTER TABLE household_sign_in ADD COLUMN writer_group TEXT;

-- A provider is asked again about its people while they are signed in.
CREATE TABLE login_checks (
  login_id     INTEGER PRIMARY KEY REFERENCES logins(id) ON DELETE CASCADE,
  -- Only readable with the client secret of the provider. Empty if it gave none.
  sealed_token TEXT,
  -- When it last said that the person may come in, and when it was last asked.
  checked_at   INTEGER NOT NULL,
  asked_at     INTEGER NOT NULL,
  -- Set while it has not answered for too long. The login does not count until it does.
  paused_at    INTEGER
);

-- Whom an owner has removed, and who does not come back by signing in again.
CREATE TABLE removed_people (
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  issuer       TEXT NOT NULL,
  subject      TEXT NOT NULL,
  name         TEXT NOT NULL,
  removed_at   INTEGER NOT NULL,
  PRIMARY KEY (household_id, issuer, subject)
);
