CREATE TABLE paper_rereads (
    filing_id bigint REFERENCES home_papers,
    model text,
    request_id text NOT NULL DEFAULT gen_random_uuid()::text,
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    used boolean NOT NULL DEFAULT false,
    error text,
    changes text[],
    PRIMARY KEY (filing_id, model)
);

CREATE TABLE reread_text (
    filing_id bigint,
    number integer,
    text text NOT NULL,
    PRIMARY KEY (filing_id, number),
    FOREIGN KEY (filing_id, number) REFERENCES paper_pages
);
CREATE INDEX reread_words ON reread_text USING gin (searchable_words(text));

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
    WHERE NOT EXISTS (SELECT FROM arranged_tagging a WHERE a.filing_id=p.id)
    UNION ALL SELECT * FROM arranged_guesses
) g
FULL JOIN (SELECT * FROM current_corrections WHERE field <> 'text') c USING (filing_id, field);
