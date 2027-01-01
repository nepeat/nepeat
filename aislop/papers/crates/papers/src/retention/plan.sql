WITH expired AS MATERIALIZED (
    SELECT id FROM home_papers
    WHERE state='deleted' AND deleted_on IS NOT NULL AND deleted_at IS NOT NULL
      AND CASE WHEN $1::bigint[] IS NULL THEN deleted_at < now() - interval '720 hours'
               ELSE id=ANY($1) END
), due AS MATERIALIZED (
    SELECT id FROM expired e WHERE NOT EXISTS (
        SELECT FROM receipt_versions v
        WHERE (v.scan=e.id AND v.digital NOT IN (SELECT id FROM expired))
           OR (v.digital=e.id AND v.scan NOT IN (SELECT id FROM expired))
    )
), affected AS MATERIALIZED (
    SELECT DISTINCT source_id, source_page FROM paper_pages WHERE filing_id IN (SELECT id FROM due)
), removing AS MATERIALIZED (
    SELECT id FROM due
    UNION
    SELECT h.id FROM home_papers h
    WHERE h.state='superseded'
      AND EXISTS (SELECT FROM paper_pages p JOIN affected USING(source_id,source_page) WHERE p.filing_id=h.id)
      AND NOT EXISTS (
          SELECT FROM paper_pages p JOIN home_papers other ON p.filing_id=other.id
          WHERE p.source_id=h.id AND other.state<>'superseded' AND other.id NOT IN (SELECT id FROM due)
      )
), sources AS (
    SELECT id AS filing, id AS source FROM removing
    UNION SELECT filing_id,source_id FROM paper_pages WHERE filing_id IN (SELECT id FROM removing)
), hashes AS (
    SELECT s.filing,p.sha256 FROM sources s JOIN home_papers h ON h.id=s.source JOIN papers p ON p.id=h.paper_id
    UNION SELECT s.filing,f.sha256 FROM sources s JOIN photo_files f ON s.source=f.filing_id
), originals AS (
    SELECT DISTINCT h.paper_id FROM home_papers h JOIN removing USING(id)
    WHERE h.paper_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM home_papers other WHERE other.paper_id=h.paper_id AND other.id NOT IN (SELECT id FROM removing)
    )
), discarded AS (
    SELECT sha256 FROM papers WHERE id IN (SELECT paper_id FROM originals)
    UNION SELECT sha256 FROM photo_files WHERE filing_id IN (SELECT id FROM removing)
), retained AS (
    SELECT sha256 FROM papers WHERE id NOT IN (SELECT paper_id FROM originals)
    UNION SELECT sha256 FROM photo_files WHERE filing_id NOT IN (SELECT id FROM removing)
    UNION SELECT sha256 FROM upload_photos
)
SELECT h.id, coalesce(h.deleted_title,h.name) AS title, h.state='superseded' AS source,
       ARRAY(SELECT sha256 FROM hashes f WHERE f.filing=h.id ORDER BY sha256) AS files,
       ARRAY(SELECT sha256 FROM hashes f WHERE f.filing=h.id AND sha256 IN (SELECT * FROM discarded)
             AND sha256 NOT IN (SELECT * FROM retained) ORDER BY sha256) AS unreferenced
FROM removing JOIN home_papers h USING(id) ORDER BY h.id
