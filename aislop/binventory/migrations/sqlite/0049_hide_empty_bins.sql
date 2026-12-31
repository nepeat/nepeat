ALTER TABLE things ADD COLUMN hide_when_empty INTEGER NOT NULL DEFAULT 0 CHECK (hide_when_empty IN (0, 1));
