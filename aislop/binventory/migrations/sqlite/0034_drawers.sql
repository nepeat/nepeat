ALTER TABLE things ADD COLUMN organizer TEXT CHECK (organizer IS NULL OR (type = 'bin' AND tier IS NULL AND slot IS NULL AND split IS NULL));
ALTER TABLE things ADD COLUMN drawer_size TEXT CHECK (drawer_size IS NULL OR (type = 'bin' AND tier IS NULL AND slot IS NULL));
ALTER TABLE things ADD COLUMN drawer_owner TEXT;
ALTER TABLE things ADD COLUMN drawer TEXT CHECK (drawer IS NULL OR (drawer_owner IS NOT NULL AND drawer_size IS NOT NULL));
CREATE UNIQUE INDEX idx_things_drawer ON things(parent_id, drawer) WHERE drawer IS NOT NULL AND drawer_owner = parent_id;
