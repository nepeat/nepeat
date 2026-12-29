ALTER TABLE papers ADD COLUMN bytes bigint CHECK (bytes >= 0);
ALTER TABLE home_papers ADD COLUMN origin text CHECK (origin IN ('Screen','Assistant','File-in'));

WITH first_upload AS (
    SELECT DISTINCT ON (part.filing_id) part.filing_id,u.through,t.bytes
    FROM upload_parts part JOIN uploads u USING(job) LEFT JOIN tickets t USING(job)
    WHERE part.filing_id IS NOT NULL
    ORDER BY part.filing_id,u.created,u.job
), assistants AS (
    UPDATE home_papers h SET origin='Assistant' FROM first_upload u
    WHERE h.id=u.filing_id AND u.through IS NOT NULL
    RETURNING h.paper_id,u.bytes
)
UPDATE papers p SET bytes=a.bytes FROM assistants a WHERE p.id=a.paper_id AND a.bytes>0;
