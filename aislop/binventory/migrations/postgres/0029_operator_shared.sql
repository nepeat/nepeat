ALTER TABLE users ADD COLUMN is_operator INTEGER NOT NULL DEFAULT 0 CHECK (is_operator IN (0, 1));
ALTER TABLE users ADD COLUMN premium INTEGER NOT NULL DEFAULT 0 CHECK (premium IN (0, 1));
UPDATE users SET is_operator = 1, premium = 1 WHERE id = 1;

ALTER TABLE households ADD COLUMN country TEXT NOT NULL DEFAULT 'United States';
ALTER TABLE households ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1) AND (paused = 0 OR closed_at IS NOT NULL));
ALTER TABLE households ADD COLUMN last_used_at BIGINT;

ALTER TABLE lookup_calls ADD COLUMN household_id BIGINT REFERENCES households(id) ON DELETE SET NULL;

CREATE TABLE claude_calls (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  household_id BIGINT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  started_at   BIGINT NOT NULL,
  sonnet       INTEGER NOT NULL CHECK (sonnet IN (0, 1)),
  pooled       INTEGER NOT NULL CHECK (pooled IN (0, 1)),
  reserved     BIGINT NOT NULL,
  nanodollars  BIGINT
);
CREATE INDEX idx_claude_month ON claude_calls(started_at);

ALTER TABLE invites ALTER COLUMN household_id DROP NOT NULL;
DROP TRIGGER keep_member ON invites;
CREATE TRIGGER keep_member AFTER INSERT OR UPDATE OF accepted_by, removed_at ON invites
  FOR EACH ROW WHEN (NEW.household_id IS NOT NULL) EXECUTE FUNCTION keep_member();
