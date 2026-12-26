-- 0 is a shelf itself. 1 and up are its tiers, counted from the lowest. Everything else has none.
ALTER TABLE things ADD COLUMN tier INTEGER CHECK (tier IS NULL OR (tier >= 0 AND type = 'bin'));
CREATE UNIQUE INDEX idx_things_tier ON things(parent, tier) WHERE tier > 0;

-- How a shelf is drawn. The server knows which looks there are.
ALTER TABLE things ADD COLUMN look TEXT CHECK (look IS NULL OR (tier IS NOT NULL AND tier = 0));
