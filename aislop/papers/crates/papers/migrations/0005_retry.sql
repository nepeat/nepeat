-- Guesses for the time being, until Claude answers.
ALTER TABLE taggings ADD COLUMN retry boolean NOT NULL DEFAULT false;

-- They count only where there are no others. A paper that is read again keeps its text, title and day until the new
-- reading is whole and has guesses that stay.
CREATE OR REPLACE VIEW source_readings AS
SELECT DISTINCT ON (paper_id) paper_id, id, plain, total FROM readings r WHERE NOT abandoned AND
    EXISTS (SELECT FROM pages WHERE reading_id = r.id AND number = 1)
ORDER BY paper_id,
    finished_at IS NOT NULL AND EXISTS (SELECT FROM taggings WHERE reading_id = r.id AND NOT retry) DESC,
    finished_at IS NOT NULL AND EXISTS (SELECT FROM taggings WHERE reading_id = r.id) DESC,
    started_at DESC, id DESC;

CREATE OR REPLACE VIEW latest_taggings AS
SELECT DISTINCT ON (reading_id) reading_id,id FROM taggings ORDER BY reading_id,retry,made_at DESC,id DESC;
