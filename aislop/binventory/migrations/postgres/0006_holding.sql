ALTER TABLE things ADD COLUMN holds_things INTEGER NOT NULL DEFAULT 0 CHECK (holds_things IN (0, 1));

UPDATE things SET holds_things = 1
WHERE type = 'asset' AND code IN (SELECT parent FROM things WHERE parent IS NOT NULL);
