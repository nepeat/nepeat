ALTER TABLE print_jobs
  ADD COLUMN custom_label TEXT,
  DROP CONSTRAINT print_subject,
  ADD CONSTRAINT print_subject CHECK (num_nonnulls(thing_id, sticker_id, custom_label) = 1),
  ADD CONSTRAINT print_custom CHECK (custom_label IS NULL OR (pole = 0 AND consumable_id IS NULL AND label_serial IS NULL));
