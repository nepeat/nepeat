WITH words AS MATERIALIZED (
    SELECT n::integer AS term, word, $2[n] AS asian,
        CASE WHEN n=$5 THEN to_tsquery('simple',left(word,2) || ':*') ELSE plainto_tsquery('english',word) END AS query,
        CASE WHEN n=$5 THEN '(^|[^[:alnum:]])' || word END AS pattern
    FROM unnest($1::text[]) WITH ORDINALITY AS words(word, n)
), terms AS MATERIALIZED (
    SELECT term, query, pattern FROM words WHERE NOT asian
), matches AS MATERIALIZED (
    SELECT p.reading_id, p.number, t.term FROM terms t
    JOIN pages p ON p.words @@ t.query
    WHERE t.pattern IS NULL OR lower(p.text COLLATE pg_c_utf8) ~ t.pattern
    UNION ALL
    SELECT p.reading_id, p.number, n::integer FROM pages p
    JOIN unnest($1::text[]) WITH ORDINALITY AS words(word, n) ON $2[n] AND holds(p.text, word)
    WHERE p.text ~ '[぀-ヿ㐀-鿿𠀀-𲎯]'
), guessed AS MATERIALIZED (
    SELECT g.tagging_id, g.field, t.term FROM terms t
    JOIN guesses g ON searchable_words(g.value) @@ t.query
    WHERE t.pattern IS NULL OR lower(g.value COLLATE pg_c_utf8) ~ t.pattern
    UNION ALL
    SELECT g.tagging_id, g.field, n::integer FROM guesses g
    JOIN unnest($1::text[]) WITH ORDINALITY AS words(word, n) ON $2[n] AND holds(g.value, word)
), corrected AS MATERIALIZED (
    SELECT c.id, t.term FROM terms t JOIN corrections c ON searchable_words(c.value) @@ t.query
    WHERE t.pattern IS NULL OR lower(c.value COLLATE pg_c_utf8) ~ t.pattern
    UNION ALL
    SELECT c.id, n::integer FROM corrections c
    JOIN unnest($1::text[]) WITH ORDINALITY AS words(word, n) ON $2[n] AND holds(c.value, word)
), described AS MATERIALIZED (
    SELECT h.id, t.term FROM terms t JOIN home_papers h ON searchable_words(h.description) @@ t.query
    WHERE h.home=$3 AND h.state='active' AND h.description<>''
        AND (t.pattern IS NULL OR lower(h.description COLLATE pg_c_utf8) ~ t.pattern)
    UNION ALL
    SELECT h.id, n::integer FROM home_papers h
    JOIN unnest($1::text[]) WITH ORDINALITY AS words(word,n) ON $2[n] AND holds(h.description,word)
    WHERE h.home=$3 AND h.state='active' AND h.description<>''
), ordered AS MATERIALIZED (
    SELECT id,reading,number,source_page FROM visible_pages WHERE home=$3
), visible AS MATERIALIZED (
    SELECT v.id, t.tagging, v.total
    FROM (SELECT id,max(reading) FILTER (WHERE number=1) AS reading,count(*)::integer AS total FROM ordered GROUP BY id) v
    JOIN home_papers h ON h.id=v.id
    LEFT JOIN (SELECT reading_id,id AS tagging FROM latest_taggings) t ON t.reading_id=v.reading AND h.paper_id IS NOT NULL
        AND NOT EXISTS (SELECT FROM arranged_tagging a WHERE a.filing_id=v.id)
)
SELECT p.id, m.term, v.number, NULL AS field, p.total FROM matches m
JOIN ordered v ON v.reading=m.reading_id AND v.source_page=m.number JOIN visible p ON p.id=v.id
UNION ALL
SELECT d.id, d.term, 0, 'description', coalesce(p.total,0) FROM described d
LEFT JOIN visible p ON p.id=d.id
WHERE p.id IS NOT NULL OR EXISTS (
    SELECT FROM home_papers h JOIN jobs j ON j.key=h.paper_id::text
    WHERE h.id=d.id AND j.kind IN ('paper','long') AND (j.given_up OR j.tries>1 AND j.error IS NOT NULL)
)
UNION ALL
SELECT p.id,term,r.number,NULL,p.total FROM reread_text r JOIN visible p ON p.id=r.filing_id
JOIN words ON CASE WHEN asian THEN holds(r.text,word) ELSE searchable_words(r.text) @@ query END
WHERE pattern IS NULL OR lower(r.text COLLATE pg_c_utf8) ~ pattern
UNION ALL
SELECT p.id, g.term, 0, g.field, p.total FROM guessed g JOIN visible p ON p.tagging=g.tagging_id
WHERE NOT EXISTS (SELECT FROM current_corrections c WHERE c.filing_id=p.id AND c.field=g.field)
UNION ALL
SELECT p.id, t.term, 0, c.field, p.total FROM corrected t JOIN current_corrections c ON c.id=t.id JOIN visible p ON p.id=c.filing_id
UNION ALL
SELECT p.id,term,0,a.field,p.total FROM arranged_guesses a JOIN visible p ON p.id=a.filing_id
JOIN words ON CASE WHEN asian THEN holds(a.value,word) ELSE searchable_words(a.value) @@ query END
WHERE NOT EXISTS (SELECT FROM current_corrections c WHERE c.filing_id=p.id AND c.field=a.field)
    AND (pattern IS NULL OR lower(a.value COLLATE pg_c_utf8) ~ pattern)
UNION ALL
SELECT p.id, 0, 0, CASE WHEN c.id IS NULL THEN coalesce(a.value,g.value) ELSE c.value END, p.total FROM visible p
LEFT JOIN guesses g ON g.tagging_id=p.tagging AND g.field='date'
LEFT JOIN arranged_guesses a ON a.filing_id=p.id AND a.field='date'
LEFT JOIN current_corrections c ON c.filing_id=p.id AND c.field='date'
WHERE $4
UNION ALL
SELECT h.id, 0, 0, NULL, 0 FROM home_papers h
WHERE $4 AND h.home=$3 AND h.state='active' AND NOT EXISTS (SELECT FROM visible WHERE id=h.id) AND EXISTS (
    SELECT FROM jobs j WHERE j.key=h.paper_id::text AND j.kind IN ('paper','long') AND (j.given_up OR j.tries>1 AND j.error IS NOT NULL)
)
