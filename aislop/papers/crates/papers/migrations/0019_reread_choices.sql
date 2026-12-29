CREATE TABLE reread_choices (
    filing_id bigint REFERENCES home_papers,
    field text,
    value text NOT NULL,
    place jsonb,
    PRIMARY KEY (filing_id, field)
);

INSERT INTO reread_choices
SELECT DISTINCT p.id, g.field, g.value, g.place
FROM paper_rereads r JOIN visible_papers p ON p.id=r.filing_id
JOIN guesses g ON g.tagging_id=p.tagging
WHERE r.finished_at IS NOT NULL AND r.error IS NULL AND g.value IS NOT NULL
  AND g.field NOT IN ('words', 'summary');
