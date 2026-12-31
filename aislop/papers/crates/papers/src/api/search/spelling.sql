WITH edits AS MATERIALIZED (
    SELECT DISTINCT overlay($1::text placing letter from i for removed) AS word
    FROM generate_series(1,length($1)+1) i
    CROSS JOIN generate_series(0,1) removed
    CROSS JOIN unnest(string_to_array('abcdefghijklmnopqrstuvwxyz',NULL) || ARRAY['']) letter
    UNION
    SELECT overlay($1 placing reverse(substr($1,i,2)) from i for 2)
    FROM generate_series(1,length($1)-1) i
), wanted AS MATERIALIZED (
    SELECT string_agg(DISTINCT nullif(plainto_tsquery('english',word)::text,''),' | ')::tsquery AS query
    FROM edits WHERE word<>$1
), sources AS (
    SELECT p.text FROM wanted w JOIN pages p ON p.words @@ w.query
    JOIN visible_pages v ON v.reading=p.reading_id AND v.source_page=p.number WHERE v.home=$2
    UNION ALL
    SELECT h.description FROM wanted w JOIN home_papers h ON searchable_words(h.description) @@ w.query
    WHERE h.home=$2 AND h.state='active' AND h.description<>'' AND NOT EXISTS (SELECT FROM receipt_versions WHERE digital=h.id)
    UNION ALL
    SELECT g.value FROM wanted w JOIN guesses g ON searchable_words(g.value) @@ w.query
    JOIN visible_papers v ON v.tagging=g.tagging_id WHERE v.home=$2
        AND NOT EXISTS (SELECT FROM current_corrections c WHERE c.filing_id=v.id AND c.field=g.field)
        AND NOT EXISTS (SELECT FROM arranged_tagging a WHERE a.filing_id=v.id)
    UNION ALL
    SELECT c.value FROM wanted w JOIN corrections c ON searchable_words(c.value) @@ w.query
    JOIN current_corrections cc ON cc.id=c.id JOIN visible_papers v ON v.id=cc.filing_id WHERE v.home=$2
    UNION ALL
    SELECT a.value FROM wanted w JOIN arranged_guesses a ON searchable_words(a.value) @@ w.query
    JOIN visible_papers v ON v.id=a.filing_id WHERE v.home=$2
        AND NOT EXISTS (SELECT FROM current_corrections c WHERE c.filing_id=v.id AND c.field=a.field)
    UNION ALL
    SELECT r.text FROM wanted w JOIN reread_text r ON searchable_words(r.text) @@ w.query
    JOIN visible_papers v ON v.id=r.filing_id WHERE v.home=$2
)
SELECT DISTINCT word FROM sources s
CROSS JOIN LATERAL regexp_split_to_table(lower(s.text COLLATE pg_c_utf8), '[^[:alnum:]]+') AS tokens(word)
JOIN edits USING(word) WHERE word<>$1 LIMIT 2
