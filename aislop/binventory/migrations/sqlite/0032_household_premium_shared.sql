ALTER TABLE households ADD COLUMN premium INTEGER NOT NULL DEFAULT 0 CHECK (premium IN (0, 1));
UPDATE households SET premium = 1 WHERE id = 1;
