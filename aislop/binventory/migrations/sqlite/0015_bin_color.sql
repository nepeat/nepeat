ALTER TABLE things ADD COLUMN bin_color TEXT CHECK (bin_color IS NULL OR (type = 'bin' AND tier IS NULL AND slot IS NULL));
