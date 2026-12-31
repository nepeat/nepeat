ALTER TABLE things ADD COLUMN hide_when_empty INTEGER;
CREATE INDEX marked_bins ON things (hide_when_empty) WHERE hide_when_empty IS NOT NULL;
