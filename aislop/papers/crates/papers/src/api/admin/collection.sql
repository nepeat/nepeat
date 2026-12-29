WITH fields AS MATERIALIZED (
    SELECT f.filing_id, f.field,
           CASE WHEN field='kind' AND value=ANY($1) THEN value
                WHEN field='date' AND value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN left(value,4) END AS bucket,
           f.state='missing' OR f.sure<$2 AS unsure
    FROM effective_fields f
),
active AS MATERIALIZED (
    SELECT h.id,h.skipped,coalesce(h.origin,CASE WHEN h.paper_id IS NULL THEN 'Arranged' ELSE 'Unknown' END) AS source,
           coalesce(max(bucket) FILTER (WHERE field='kind'),'Paper') AS kind,
           coalesce(max(bucket) FILTER (WHERE field='date'),'Undated') AS year
    FROM home_papers h LEFT JOIN fields f ON f.filing_id=h.id
    WHERE h.state='active' GROUP BY h.id
),
counts AS (
    SELECT 'kind' AS category,kind AS label,count(*) AS n FROM active GROUP BY kind
    UNION ALL SELECT 'year',year,count(*) FROM active GROUP BY year
    UNION ALL SELECT 'source',source,count(*) FROM active GROUP BY source
    UNION ALL SELECT 'questions',field,count(*) FROM fields JOIN active ON id=filing_id
        WHERE unsure AND NOT skipped GROUP BY field
)
SELECT jsonb_build_object(
    'count',(SELECT count(*) FROM active),
    'pages',(SELECT count(*) FROM paper_pages JOIN active ON id=filing_id),
    'bytes',coalesce(sum(bytes),0),'unknownBytes',count(*) FILTER (WHERE bytes IS NULL),
    'kind',coalesce((SELECT jsonb_object_agg(label,n) FROM counts WHERE category='kind'),'{}'),
    'year',coalesce((SELECT jsonb_object_agg(label,n) FROM counts WHERE category='year'),'{}'),
    'source',coalesce((SELECT jsonb_object_agg(label,n) FROM counts WHERE category='source'),'{}'),
    'questions',coalesce((SELECT jsonb_object_agg(label,n) FROM counts WHERE category='questions'),'{}')
) FROM papers
