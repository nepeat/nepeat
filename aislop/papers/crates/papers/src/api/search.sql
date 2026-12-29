WITH terms AS MATERIALIZED (
    SELECT n::integer AS term, plainto_tsquery('english', word) AS query
    FROM unnest($1::text[]) WITH ORDINALITY AS words(word, n)
    WHERE NOT $2[n]
), matches AS MATERIALIZED (
    SELECT p.reading_id, p.number, t.term FROM terms t
    JOIN pages p ON p.words @@ t.query
    UNION ALL
    SELECT p.reading_id, p.number, n::integer FROM pages p
    JOIN unnest($1::text[]) WITH ORDINALITY AS words(word, n) ON $2[n] AND holds(p.text, word)
    WHERE p.text ~ '[぀-ヿ㐀-鿿𠀀-𲎯]'
), guessed AS MATERIALIZED (
    SELECT g.tagging_id, g.field, t.term FROM terms t
    JOIN guesses g ON searchable_words(g.value) @@ t.query
    UNION ALL
    SELECT g.tagging_id, g.field, n::integer FROM guesses g
    JOIN unnest($1::text[]) WITH ORDINALITY AS words(word, n) ON $2[n] AND holds(g.value, word)
), corrected AS MATERIALIZED (
    SELECT c.id, t.term FROM terms t JOIN corrections c ON searchable_words(c.value) @@ t.query
    UNION ALL
    SELECT c.id, n::integer FROM corrections c
    JOIN unnest($1::text[]) WITH ORDINALITY AS words(word, n) ON $2[n] AND holds(c.value, word)
), ordered AS MATERIALIZED (
    SELECT id,reading,number,source_page FROM visible_pages WHERE home=$3
), visible AS MATERIALIZED (
    SELECT v.id, t.tagging, v.total
    FROM (SELECT id,max(reading) FILTER (WHERE number=1) AS reading,count(*)::integer AS total FROM ordered GROUP BY id) v
    LEFT JOIN (SELECT reading_id,id AS tagging FROM latest_taggings) t ON t.reading_id=v.reading
)
SELECT p.id, m.term, v.number, NULL AS field, p.total FROM matches m
JOIN ordered v ON v.reading=m.reading_id AND v.source_page=m.number JOIN visible p ON p.id=v.id
UNION ALL
SELECT p.id, g.term, 0, g.field, p.total FROM guessed g JOIN visible p ON p.tagging=g.tagging_id
WHERE NOT EXISTS (SELECT FROM current_corrections c WHERE c.filing_id=p.id AND c.field=g.field)
UNION ALL
SELECT p.id, t.term, 0, c.field, p.total FROM corrected t JOIN current_corrections c ON c.id=t.id JOIN visible p ON p.id=c.filing_id
UNION ALL
SELECT p.id, 0, 0, CASE WHEN c.id IS NULL THEN g.value ELSE c.value END, p.total FROM visible p
LEFT JOIN guesses g ON g.tagging_id=p.tagging AND g.field='date'
LEFT JOIN current_corrections c ON c.filing_id=p.id AND c.field='date'
WHERE $4
