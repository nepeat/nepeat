ALTER TABLE users ADD COLUMN gamification INTEGER NOT NULL DEFAULT 1 CHECK (gamification IN (0, 1));
