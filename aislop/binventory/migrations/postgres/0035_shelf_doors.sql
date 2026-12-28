ALTER TABLE things ADD COLUMN doors TEXT CHECK (doors IS NULL OR (tier IS NOT NULL AND tier = 0));
