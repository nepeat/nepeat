ALTER TABLE home_papers
    ALTER COLUMN paper_id DROP NOT NULL,
    ADD COLUMN state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','superseded','deleted')),
    ADD COLUMN deleted_title text,
    ADD COLUMN deleted_on date,
    ADD COLUMN deleted_at timestamptz;

CREATE TABLE arrangements (
    token text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    home text NOT NULL,
    action text NOT NULL,
    made_at timestamptz NOT NULL DEFAULT now(),
    reverses text UNIQUE REFERENCES arrangements
);
CREATE TABLE arranged_papers (
    token text NOT NULL REFERENCES arrangements,
    filing_id bigint NOT NULL REFERENCES home_papers,
    revision text NOT NULL,
    prior_state text NOT NULL,
    prior_deleted date,
    prior_deleted_at timestamptz,
    PRIMARY KEY (token, filing_id)
);

ALTER TABLE corrections
    ALTER COLUMN paper_id DROP NOT NULL,
    ADD COLUMN derived_id bigint REFERENCES home_papers,
    ADD CONSTRAINT one_target CHECK ((paper_id IS NULL) <> (derived_id IS NULL));

CREATE OR REPLACE VIEW current_corrections AS
SELECT DISTINCT ON (c.home, c.paper_id, c.derived_id, c.field) coalesce(c.derived_id,h.id) AS filing_id, c.*
FROM corrections c LEFT JOIN home_papers h USING(home, paper_id)
WHERE NOT EXISTS (SELECT FROM decisions d JOIN decisions u ON u.reverses=d.token WHERE d.correction_id = c.id)
ORDER BY c.home, c.paper_id, c.derived_id, c.field, c.id DESC;

CREATE OR REPLACE FUNCTION new_correction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE home_papers SET revision = gen_random_uuid()::text, decision = NULL
    WHERE home=NEW.home AND (paper_id=NEW.paper_id OR id=NEW.derived_id);
    RETURN NEW;
END $$;

-- Only new guesses for a paper that is shown change it for a person. A reading alone does not, and an answer about a paper in
-- the trash must not stand in the way of an undo.
DROP TRIGGER new_reading ON readings;
CREATE OR REPLACE FUNCTION new_reading_or_tagging() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE home_papers SET revision = gen_random_uuid()::text WHERE state='active' AND paper_id =
        (SELECT paper_id FROM readings WHERE id = NEW.reading_id);
    RETURN NEW;
END $$;
ALTER FUNCTION new_reading_or_tagging RENAME TO new_tagging;

CREATE OR REPLACE VIEW visible_pages AS
SELECT h.id, h.home, p.number, p.source_id, p.source_page, r.id AS reading
FROM home_papers h JOIN paper_pages p ON h.id=p.filing_id
JOIN home_papers s ON s.id=p.source_id AND s.home=h.home
JOIN source_readings r ON r.paper_id=s.paper_id AND p.source_page<=r.total
WHERE h.state='active';

CREATE OR REPLACE VIEW visible_papers AS
SELECT d.id, d.home, d.revision, d.skipped, n.reading, n.total, n.ready, t.id AS tagging
FROM home_papers d JOIN (
    SELECT v.id, max(v.reading) FILTER (WHERE v.number=1) AS reading, count(*)::integer AS total, count(p.number) AS ready
    FROM visible_pages v LEFT JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page GROUP BY v.id
) n ON n.id=d.id
LEFT JOIN latest_taggings t ON t.reading_id=n.reading AND d.paper_id IS NOT NULL;

CREATE TABLE arranged_guesses (
    filing_id bigint NOT NULL REFERENCES home_papers,
    field text NOT NULL,
    state text NOT NULL,
    value text,
    place jsonb,
    sure real NOT NULL,
    PRIMARY KEY (filing_id, field)
);
CREATE INDEX arranged_words ON arranged_guesses USING gin (searchable_words(value));

CREATE OR REPLACE VIEW effective_fields AS
SELECT coalesce(c.filing_id, g.filing_id) AS filing_id, coalesce(c.field, g.field) AS field,
    CASE WHEN c.id IS NULL THEN g.state WHEN c.value IS NULL THEN 'none' ELSE 'found' END AS state,
    CASE WHEN c.id IS NULL THEN g.value ELSE c.value END AS value,
    CASE WHEN c.id IS NULL THEN g.place ELSE c.place END AS place,
    CASE WHEN c.id IS NULL THEN g.sure ELSE 1 END AS sure,
    c.id IS NOT NULL AS corrected, g.value AS guessed, g.place AS guessed_place
FROM (
    SELECT p.id AS filing_id, g.field, g.state, g.value, g.place, g.sure
    FROM visible_papers p JOIN guesses g ON g.tagging_id=p.tagging
    UNION ALL SELECT * FROM arranged_guesses
) g
FULL JOIN (SELECT * FROM current_corrections WHERE field <> 'text') c USING (filing_id, field);
