ALTER TABLE uploads ADD COLUMN joined boolean;
-- The photos of a long page until they are joined.
CREATE TABLE upload_photos (
    job text NOT NULL REFERENCES uploads,
    number integer NOT NULL,
    sha256 text NOT NULL,
    name text NOT NULL,
    media_type text NOT NULL,
    bytes bigint NOT NULL,
    PRIMARY KEY (job, number)
);
ALTER TABLE photo_files ADD COLUMN extra_for integer CHECK (extra_for > 0 AND extra_for < number);

CREATE OR REPLACE VIEW visible_photos AS
SELECT v.id, v.home, v.number, coalesce(f.sha256,p.sha256) AS sha256,
       coalesce(f.name,h.name) AS name, coalesce(f.media_type,h.media_type) AS media_type,
       v.number AS page
FROM visible_pages v
JOIN home_papers h ON h.id=v.source_id AND h.home=v.home
JOIN papers p ON p.id=h.paper_id
LEFT JOIN photo_files f ON f.filing_id=h.id AND f.number=v.source_page AND f.extra_for IS NULL
WHERE f.filing_id IS NOT NULL OR (v.source_page=1 AND h.media_type IN ('image/jpeg','image/png','image/webp'))
UNION ALL
SELECT v.id, v.home,
       ((SELECT max(number) FROM paper_pages WHERE filing_id=v.id)
        + row_number() OVER (PARTITION BY v.id ORDER BY v.number,f.number))::integer,
       f.sha256, f.name, f.media_type, v.number
FROM visible_pages v
JOIN photo_files f ON f.filing_id=v.source_id AND f.extra_for=v.source_page;
