CREATE TABLE photo_files (
    filing_id bigint NOT NULL REFERENCES home_papers,
    number integer NOT NULL CHECK (number > 0),
    sha256 text NOT NULL,
    name text NOT NULL,
    media_type text NOT NULL CHECK (media_type IN ('image/jpeg','image/png','image/webp')),
    recovered boolean NOT NULL DEFAULT false,
    PRIMARY KEY (filing_id, number)
);

CREATE VIEW visible_photos AS
SELECT v.id, v.home, v.number, coalesce(f.sha256,p.sha256) AS sha256,
       coalesce(f.name,h.name) AS name, coalesce(f.media_type,h.media_type) AS media_type
FROM visible_pages v
JOIN home_papers h ON h.id=v.source_id AND h.home=v.home
JOIN papers p ON p.id=h.paper_id
LEFT JOIN photo_files f ON f.filing_id=h.id AND f.number=v.source_page
WHERE f.filing_id IS NOT NULL OR (v.source_page=1 AND h.media_type IN ('image/jpeg','image/png','image/webp'));

ALTER TABLE tickets ADD COLUMN photo_page integer CHECK (photo_page IS NULL OR (photo_page>0 AND filing_id IS NOT NULL));
