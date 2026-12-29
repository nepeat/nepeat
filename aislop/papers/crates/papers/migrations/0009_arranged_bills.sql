ALTER TABLE taggings
    ALTER COLUMN reading_id DROP NOT NULL,
    ADD COLUMN filing_id bigint REFERENCES home_papers,
    ADD CONSTRAINT one_tagging_target CHECK ((reading_id IS NULL) <> (filing_id IS NULL));

ALTER TABLE arranged_tagging
    ADD COLUMN line_tagging bigint REFERENCES taggings,
    -- The first pages, whose lines are those of this answer and no others.
    ADD COLUMN line_pages integer;
ALTER TABLE line_corrections ADD COLUMN printed bigint REFERENCES bills;

CREATE OR REPLACE VIEW current_line_corrections AS
SELECT DISTINCT ON (c.home,c.line_id) c.*
FROM line_corrections c
WHERE NOT EXISTS (SELECT FROM decisions u WHERE u.reverses=c.decision)
ORDER BY c.home,c.line_id,c.id DESC;

-- Where the answer for a split or joined paper does not count, the lines are those of the file.
CREATE OR REPLACE VIEW visible_bill_lines AS
SELECT v.id AS filing_id, v.home, l.id AS line_id, v.number AS page,
       printed.number, printed.kind, printed.name, printed.quantity,
       printed.amount, printed.place, b.currency AS printed_currency,
       coalesce(left(total.value,3),b.currency,left(c.value,3)) AS currency,
       b.sure AND printed.tagging_id IS NOT DISTINCT FROM best.id AS sure,
       c.id IS NOT NULL AS corrected, c.value, c.place AS corrected_place, printed.tagging_id
FROM visible_pages v
JOIN readings r ON r.id=v.reading
JOIN lines l ON l.paper_id=r.paper_id AND (l.place->>'page')::integer=v.source_page
LEFT JOIN latest_taggings t ON t.reading_id=v.reading
LEFT JOIN arranged_tagging a ON a.filing_id=v.id
CROSS JOIN LATERAL (SELECT CASE WHEN v.number<=a.line_pages THEN a.line_tagging ELSE t.id END AS id) best
LEFT JOIN current_line_corrections c ON c.home=v.home AND c.line_id=l.id
LEFT JOIN current_corrections total ON total.filing_id=v.id AND total.field='amount'
JOIN LATERAL (
    SELECT bl.* FROM bill_lines bl JOIN taggings tag ON tag.id=bl.tagging_id
    WHERE bl.line_id=l.id AND (bl.tagging_id=best.id
        OR bl.tagging_id=c.printed
        OR (c.id IS NOT NULL AND c.printed IS NULL AND tag.reading_id IS NOT NULL))
    ORDER BY (bl.tagging_id=best.id) DESC NULLS LAST, tag.made_at DESC, bl.tagging_id DESC LIMIT 1
) printed ON true
JOIN bills b ON b.tagging_id=printed.tagging_id
WHERE b.currency IS NOT NULL OR c.value IS NOT NULL;
