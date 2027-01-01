ALTER TABLE decisions ADD COLUMN batch text;
CREATE INDEX decisions_by_batch ON decisions (batch) WHERE batch IS NOT NULL;
