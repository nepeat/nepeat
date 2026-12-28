CREATE TABLE households (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  closed_at  INTEGER
);
INSERT INTO households (name, created_at) VALUES ('Home', COALESCE((SELECT MIN(created_at) FROM users), 0));

CREATE TABLE members (
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  joined_at    INTEGER NOT NULL,
  printer_id   INTEGER,
  PRIMARY KEY (household_id, user_id)
);
CREATE INDEX idx_members_user ON members(user_id);
INSERT INTO members (household_id, user_id, role, joined_at, printer_id)
SELECT 1, u.id, CASE WHEN i.id IS NULL THEN 'owner' ELSE 'member' END, u.created_at, u.last_printer_id
FROM users u LEFT JOIN invites i ON i.accepted_by = u.id WHERE i.removed_at IS NULL;

CREATE TABLE codes (
  short_id     TEXT PRIMARY KEY NOT NULL,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE
);
INSERT INTO codes SELECT substr(id, 1, 6), 1 FROM things;
CREATE TRIGGER keep_code AFTER INSERT ON things BEGIN
  INSERT INTO codes (short_id, household_id) VALUES (substr(NEW.id, 1, 6), 1);
END;

ALTER TABLE invites ADD COLUMN household_id INTEGER NOT NULL DEFAULT 1 CHECK (household_id = 1);
ALTER TABLE print_daemons ADD COLUMN household_id INTEGER NOT NULL DEFAULT 1 CHECK (household_id = 1);
ALTER TABLE assistant_tokens ADD COLUMN household_id INTEGER NOT NULL DEFAULT 1 CHECK (household_id = 1);
ALTER TABLE assistant_authorizations ADD COLUMN household_id INTEGER NOT NULL DEFAULT 1 CHECK (household_id = 1);

CREATE TRIGGER first_owner AFTER INSERT ON users WHEN NOT EXISTS (SELECT 1 FROM users WHERE id <> NEW.id) BEGIN
  INSERT INTO members (household_id, user_id, role, joined_at) VALUES (1, NEW.id, 'owner', NEW.created_at);
END;
CREATE TRIGGER new_member AFTER INSERT ON invites
WHEN NEW.accepted_by IS NOT NULL AND NEW.removed_at IS NULL BEGIN
  INSERT INTO members (household_id, user_id, role, joined_at)
    SELECT 1, id, 'member', created_at FROM users WHERE id = NEW.accepted_by
    ON CONFLICT (household_id, user_id) DO UPDATE SET role = 'member';
END;
CREATE TRIGGER keep_member AFTER UPDATE OF accepted_by ON invites
WHEN NEW.accepted_by IS NOT NULL AND NEW.removed_at IS NULL BEGIN
  INSERT INTO members (household_id, user_id, role, joined_at)
    SELECT 1, id, 'member', created_at FROM users WHERE id = NEW.accepted_by
    ON CONFLICT (household_id, user_id) DO UPDATE SET role = 'member';
END;
CREATE TRIGGER remove_member AFTER UPDATE OF removed_at ON invites
WHEN NEW.accepted_by IS NOT NULL AND NEW.removed_at IS NOT NULL BEGIN
  DELETE FROM members WHERE user_id = NEW.accepted_by;
END;
CREATE TRIGGER keep_printer AFTER UPDATE OF last_printer_id ON users BEGIN
  UPDATE members SET printer_id = NEW.last_printer_id WHERE user_id = NEW.id;
END;
