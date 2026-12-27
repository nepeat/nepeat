ALTER TABLE things ADD COLUMN split TEXT CHECK (split IS NULL OR (type = 'bin' AND tier IS NULL));
ALTER TABLE things ADD COLUMN slot TEXT COLLATE pg_c_utf8 CHECK (slot IS NULL OR (type = 'bin' AND tier IS NULL AND split IS NULL AND portable = 0));
CREATE UNIQUE INDEX idx_things_slot ON things(parent_id, slot) WHERE slot IS NOT NULL;

ALTER TABLE print_jobs ADD COLUMN consumable_id TEXT COLLATE pg_c_utf8 REFERENCES things(id);
