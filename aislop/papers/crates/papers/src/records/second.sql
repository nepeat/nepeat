SELECT h.id, t.id, CASE WHEN $2::bigint IS NOT NULL THEN body.content END
FROM home_papers h
LEFT JOIN arranged_tagging a ON a.filing_id=h.id
LEFT JOIN LATERAL (
    SELECT id,total FROM source_readings WHERE paper_id=h.paper_id LIMIT 1
) r ON a.filing_id IS NULL
LEFT JOIN LATERAL (
    SELECT id FROM latest_taggings WHERE reading_id=r.id LIMIT 1
) original ON true
JOIN taggings t ON t.id=CASE WHEN a.filing_id IS NULL THEN original.id ELSE a.line_tagging END
CROSS JOIN LATERAL (
    SELECT string_agg(left(p.text,6000),E'\n' ORDER BY pp.number) AS content
    FROM (
        SELECT number,source_id,source_page FROM paper_pages WHERE filing_id=h.id ORDER BY number LIMIT 6
    ) pp
    JOIN home_papers src ON src.id=pp.source_id AND src.home=h.home
    LEFT JOIN LATERAL (
        SELECT id FROM source_readings WHERE paper_id=src.paper_id LIMIT 1
    ) source ON true
    LEFT JOIN pages p ON p.reading_id=source.id AND p.number=pp.source_page
    HAVING count(*) BETWEEN 1 AND 5 AND max(pp.number)=count(*)
        AND (a.filing_id IS NOT NULL OR count(*)=r.total)
        AND count(p.text)=count(*) AND bool_and(p.text ~ '[^[:space:]]')
        AND sum(length(p.text))+count(*)-1<=6000
) body
WHERE h.home=$1 AND h.state='active' AND ($2::bigint IS NULL OR h.id=$2)
  AND t.tagger=$3 AND NOT t.retry
  AND (a.filing_id IS NULL OR (a.finished_at IS NOT NULL AND a.tagger=$3))
  AND ($2 IS NOT NULL OR NOT EXISTS (
      SELECT FROM second_readings s WHERE s.filing_id=h.id AND s.tagging_id=t.id
  ))
ORDER BY h.id
