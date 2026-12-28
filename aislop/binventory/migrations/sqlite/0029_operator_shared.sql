ALTER TABLE users ADD COLUMN is_operator INTEGER NOT NULL DEFAULT 0 CHECK (is_operator IN (0, 1));
ALTER TABLE users ADD COLUMN premium INTEGER NOT NULL DEFAULT 0 CHECK (premium IN (0, 1));
UPDATE users SET is_operator = 1, premium = 1 WHERE id = 1;

ALTER TABLE households ADD COLUMN country TEXT NOT NULL DEFAULT 'United States';
ALTER TABLE households ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1) AND (paused = 0 OR closed_at IS NOT NULL));
ALTER TABLE households ADD COLUMN last_used_at INTEGER;

ALTER TABLE lookup_calls ADD COLUMN household_id INTEGER REFERENCES households(id) ON DELETE SET NULL;

CREATE TABLE claude_calls (
  id           INTEGER PRIMARY KEY,
  household_id INTEGER NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  started_at   INTEGER NOT NULL,
  sonnet       INTEGER NOT NULL CHECK (sonnet IN (0, 1)),
  pooled       INTEGER NOT NULL CHECK (pooled IN (0, 1)),
  reserved     INTEGER NOT NULL,
  nanodollars  INTEGER
);
CREATE INDEX idx_claude_month ON claude_calls(started_at);

ALTER TABLE invites DROP COLUMN household_id;
ALTER TABLE invites ADD COLUMN household_id INTEGER DEFAULT 1 CHECK (household_id IS 1);
