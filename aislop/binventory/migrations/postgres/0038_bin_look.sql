ALTER TABLE things ADD COLUMN bin_look TEXT CHECK (
  bin_look IS NULL OR (type = 'bin' AND tier IS NULL AND slot IS NULL
    AND split IS NULL AND organizer IS NULL AND toolbox IS NULL AND grid IS NULL)
);
