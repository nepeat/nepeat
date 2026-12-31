CREATE TEMP TABLE originals ON COMMIT DROP AS
SELECT DISTINCT paper_id FROM removing r WHERE paper_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM home_papers h WHERE h.paper_id=r.paper_id AND h.id NOT IN (SELECT id FROM removing)
);
CREATE TEMP TABLE surviving_lines ON COMMIT DROP AS
SELECT c.decision,c.printed,c.line_id,min(h.id) AS survivor
FROM line_corrections c JOIN decisions d ON d.token=c.decision
LEFT JOIN taggings t ON t.id=c.printed
JOIN lines l ON l.id=c.line_id
JOIN home_papers s ON s.home=c.home AND s.paper_id=l.paper_id
JOIN paper_pages p ON p.source_id=s.id AND p.source_page=(l.place->>'page')::integer
JOIN home_papers h ON h.id=p.filing_id AND h.home=c.home
WHERE (d.filing_id IN (SELECT id FROM removing) OR t.filing_id IN (SELECT id FROM removing))
    AND h.state IN ('active','deleted') AND h.id NOT IN (SELECT id FROM removing)
GROUP BY c.decision,c.printed,c.line_id;
UPDATE decisions d SET filing_id=s.survivor FROM surviving_lines s
WHERE (d.token=s.decision OR d.reverses=s.decision) AND d.filing_id IN (SELECT id FROM removing);
DELETE FROM bill_lines b USING taggings t
WHERE b.tagging_id=t.id AND t.filing_id IN (SELECT id FROM removing)
    AND t.id IN (SELECT printed FROM surviving_lines)
    AND NOT EXISTS (SELECT FROM surviving_lines s WHERE s.printed=t.id AND s.line_id=b.line_id);
UPDATE taggings t SET filing_id=s.survivor FROM (
    SELECT printed,min(survivor) AS survivor FROM surviving_lines GROUP BY printed
) s WHERE t.id=s.printed AND t.filing_id IN (SELECT id FROM removing);
CREATE TEMP TABLE old_tags ON COMMIT DROP AS
SELECT id FROM taggings WHERE filing_id IN (SELECT id FROM removing)
    OR reading_id IN (SELECT id FROM readings WHERE paper_id IN (SELECT paper_id FROM originals));
CREATE TEMP TABLE old_actions ON COMMIT DROP AS
SELECT token FROM arranged_papers WHERE filing_id IN (SELECT id FROM removing);
CREATE TEMP TABLE old_uploads ON COMMIT DROP AS
SELECT DISTINCT job FROM upload_parts WHERE filing_id IN (SELECT id FROM removing);

DELETE FROM jobs WHERE kind IN ('paper','long') AND key IN (SELECT paper_id::text FROM originals)
    OR kind='arranged' AND key IN (SELECT id::text FROM removing);
DELETE FROM receipt_versions WHERE scan IN (SELECT id FROM removing) AND digital IN (SELECT id FROM removing);
DELETE FROM upload_parts WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM uploads WHERE job IN (SELECT job FROM old_uploads)
    AND NOT EXISTS (SELECT FROM upload_parts p WHERE p.job=uploads.job)
    AND NOT EXISTS (SELECT FROM upload_photos p WHERE p.job=uploads.job);
DELETE FROM tickets WHERE filing_id IN (SELECT id FROM removing)
    OR job IN (SELECT job FROM old_uploads) AND NOT EXISTS (SELECT FROM uploads u WHERE u.job=tickets.job);
DELETE FROM arranged_papers WHERE token IN (SELECT token FROM old_actions);
DELETE FROM arrangements WHERE token IN (SELECT token FROM old_actions) OR reverses IN (SELECT token FROM old_actions);
DELETE FROM questions WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM estimates WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM paper_rereads WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM reread_text WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM reread_choices WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM arranged_guesses WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM arranged_tagging WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM line_corrections WHERE decision IN (SELECT token FROM decisions WHERE filing_id IN (SELECT id FROM removing));
DELETE FROM decisions WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM corrections c WHERE derived_id IN (SELECT id FROM removing)
    OR (home,paper_id) IN (SELECT home,paper_id FROM removing)
    OR paper_id IN (SELECT paper_id FROM originals);
DELETE FROM guesses WHERE tagging_id IN (SELECT id FROM old_tags);
DELETE FROM bill_lines WHERE tagging_id IN (SELECT id FROM old_tags)
    OR line_id IN (SELECT id FROM lines WHERE paper_id IN (SELECT paper_id FROM originals));
DELETE FROM bills WHERE tagging_id IN (SELECT id FROM old_tags);
DELETE FROM taggings WHERE id IN (SELECT id FROM old_tags);
DELETE FROM lines WHERE paper_id IN (SELECT paper_id FROM originals);
DELETE FROM pages WHERE reading_id IN (SELECT id FROM readings WHERE paper_id IN (SELECT paper_id FROM originals));
DELETE FROM readings WHERE paper_id IN (SELECT paper_id FROM originals);
DELETE FROM photo_files WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM paper_pages WHERE filing_id IN (SELECT id FROM removing);
DELETE FROM home_papers WHERE id IN (SELECT id FROM removing);
DELETE FROM papers WHERE id IN (SELECT paper_id FROM originals);
