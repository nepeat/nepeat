ALTER TABLE things ADD COLUMN toolbox TEXT CHECK (toolbox IS NULL OR (type = 'bin' AND tier IS NULL AND slot IS NULL AND split IS NULL AND organizer IS NULL));
ALTER TABLE things ADD COLUMN grid TEXT CHECK (grid IS NULL OR (type = 'bin' AND tier IS NULL AND slot IS NULL AND split IS NULL AND organizer IS NULL AND toolbox IS NULL));
ALTER TABLE things ADD COLUMN compartment_owner TEXT;
ALTER TABLE things ADD COLUMN compartment TEXT CHECK (compartment IS NULL OR compartment_owner IS NOT NULL);
