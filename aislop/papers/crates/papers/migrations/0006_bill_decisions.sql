CREATE TABLE line_corrections (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    home text NOT NULL,
    line_id bigint NOT NULL REFERENCES lines,
    decision text NOT NULL UNIQUE REFERENCES decisions,
    value text,
    place jsonb
);
CREATE INDEX line_decisions ON line_corrections(home,line_id,id);
CREATE INDEX readings_of_line ON bill_lines(line_id,tagging_id);
CREATE INDEX line_words ON bill_lines USING gin (searchable_words(name || ' ' || coalesce(quantity,'')));

CREATE VIEW current_line_corrections AS
SELECT DISTINCT ON (c.home,c.line_id) c.*
FROM line_corrections c
WHERE NOT EXISTS (SELECT FROM decisions u WHERE u.reverses=c.decision)
ORDER BY c.home,c.line_id,c.id DESC;

CREATE VIEW visible_bill_lines AS
SELECT v.id AS filing_id, v.home, l.id AS line_id, v.number AS page,
       printed.number, printed.kind, printed.name, printed.quantity,
       printed.amount, printed.place, b.currency AS printed_currency,
       coalesce(left(total.value,3),b.currency,left(c.value,3)) AS currency,
       b.sure AND printed.tagging_id IS NOT DISTINCT FROM t.id AS sure,
       c.id IS NOT NULL AS corrected, c.value, c.place AS corrected_place
FROM visible_pages v
JOIN readings r ON r.id=v.reading
JOIN lines l ON l.paper_id=r.paper_id AND (l.place->>'page')::integer=v.source_page
LEFT JOIN latest_taggings t ON t.reading_id=v.reading
LEFT JOIN current_line_corrections c ON c.home=v.home AND c.line_id=l.id
LEFT JOIN current_corrections total ON total.filing_id=v.id AND total.field='amount'
JOIN LATERAL (
    SELECT bl.* FROM bill_lines bl JOIN taggings tag ON tag.id=bl.tagging_id
    WHERE bl.line_id=l.id AND (bl.tagging_id=t.id OR c.id IS NOT NULL)
    ORDER BY (bl.tagging_id=t.id) DESC NULLS LAST, tag.made_at DESC, bl.tagging_id DESC LIMIT 1
) printed ON true
JOIN bills b ON b.tagging_id=printed.tagging_id
WHERE b.currency IS NOT NULL OR c.value IS NOT NULL;
