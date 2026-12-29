ALTER TABLE readings ADD COLUMN plain boolean NOT NULL DEFAULT false;

CREATE TABLE home_papers (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    home text NOT NULL,
    paper_id bigint NOT NULL REFERENCES papers,
    name text NOT NULL,
    media_type text NOT NULL,
    revision text NOT NULL DEFAULT gen_random_uuid()::text,
    decision text,
    skipped boolean NOT NULL DEFAULT false,
    UNIQUE (home, paper_id)
);
CREATE INDEX homes_of_paper ON home_papers(paper_id);

CREATE TABLE paper_pages (
    filing_id bigint NOT NULL REFERENCES home_papers,
    number integer NOT NULL CHECK (number > 0),
    source_id bigint NOT NULL REFERENCES home_papers,
    source_page integer NOT NULL CHECK (source_page > 0),
    PRIMARY KEY (filing_id, number)
);
CREATE INDEX pages_of_source ON paper_pages(source_id,source_page);

CREATE FUNCTION pages_of_file() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'home_papers' THEN
        INSERT INTO paper_pages
            SELECT NEW.id, n, NEW.id, n FROM generate_series(1, (
                SELECT total FROM readings WHERE paper_id=NEW.paper_id AND NOT abandoned ORDER BY started_at DESC,id DESC LIMIT 1
            )) n;
    ELSE
        INSERT INTO paper_pages SELECT h.id, n, h.id, n FROM home_papers h
            CROSS JOIN generate_series(1,NEW.total) n WHERE h.paper_id=NEW.paper_id ON CONFLICT DO NOTHING;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER pages_of_filing AFTER INSERT ON home_papers FOR EACH ROW EXECUTE FUNCTION pages_of_file();
CREATE TRIGGER pages_of_reading AFTER INSERT ON readings FOR EACH ROW EXECUTE FUNCTION pages_of_file();

CREATE TABLE decisions (
    token text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    filing_id bigint NOT NULL REFERENCES home_papers,
    revision text NOT NULL DEFAULT gen_random_uuid()::text,
    previous text NOT NULL,
    correction_id bigint UNIQUE REFERENCES corrections,
    skipped_before boolean NOT NULL,
    reverses text UNIQUE REFERENCES decisions,
    made_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (filing_id, previous)
);

CREATE VIEW current_corrections AS
SELECT DISTINCT ON (c.home, c.paper_id, c.field) h.id AS filing_id, c.*
FROM corrections c LEFT JOIN home_papers h USING(home, paper_id)
WHERE NOT EXISTS (SELECT FROM decisions d JOIN decisions u ON u.reverses=d.token WHERE d.correction_id = c.id)
ORDER BY c.home, c.paper_id, c.field, c.id DESC;

CREATE FUNCTION new_reading_or_tagging() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'readings' THEN
        UPDATE home_papers SET revision = gen_random_uuid()::text WHERE paper_id = NEW.paper_id;
    ELSE
        UPDATE home_papers SET revision = gen_random_uuid()::text WHERE paper_id =
            (SELECT paper_id FROM readings WHERE id = NEW.reading_id);
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER new_reading AFTER INSERT ON readings FOR EACH ROW EXECUTE FUNCTION new_reading_or_tagging();
CREATE TRIGGER new_tagging AFTER INSERT ON taggings FOR EACH ROW EXECUTE FUNCTION new_reading_or_tagging();

CREATE FUNCTION new_correction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE home_papers SET revision = gen_random_uuid()::text, decision = NULL
    WHERE home=NEW.home AND paper_id=NEW.paper_id;
    RETURN NEW;
END $$;
CREATE TRIGGER new_correction AFTER INSERT ON corrections FOR EACH ROW EXECUTE FUNCTION new_correction();

-- A paper that is read again keeps its text, title and day until the new reading is whole and tagged.
CREATE VIEW source_readings AS
SELECT DISTINCT ON (paper_id) paper_id, id, plain, total FROM readings r WHERE NOT abandoned AND
    EXISTS (SELECT FROM pages WHERE reading_id = r.id AND number = 1)
ORDER BY paper_id,
    finished_at IS NOT NULL AND EXISTS (SELECT FROM taggings WHERE reading_id = r.id) DESC,
    started_at DESC, id DESC;

CREATE VIEW latest_taggings AS
SELECT DISTINCT ON (reading_id) reading_id,id FROM taggings ORDER BY reading_id,made_at DESC,id DESC;

CREATE VIEW visible_pages AS
SELECT h.id, h.home, p.number, p.source_id, p.source_page, r.id AS reading
FROM home_papers h JOIN paper_pages p ON h.id=p.filing_id
JOIN home_papers s ON s.id=p.source_id AND s.home=h.home
JOIN source_readings r ON r.paper_id=s.paper_id AND p.source_page<=r.total;

CREATE VIEW visible_papers AS
SELECT d.id, d.home, d.revision, d.skipped, n.reading, n.total, n.ready, t.id AS tagging
FROM home_papers d JOIN (
    SELECT v.id, max(v.reading) FILTER (WHERE v.number=1) AS reading, count(*)::integer AS total, count(p.number) AS ready
    FROM visible_pages v LEFT JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page GROUP BY v.id
) n ON n.id=d.id
LEFT JOIN latest_taggings t ON t.reading_id=n.reading;

CREATE VIEW effective_fields AS
SELECT coalesce(c.filing_id, g.filing_id) AS filing_id, coalesce(c.field, g.field) AS field,
    CASE WHEN c.id IS NULL THEN g.state WHEN c.value IS NULL THEN 'none' ELSE 'found' END AS state,
    CASE WHEN c.id IS NULL THEN g.value ELSE c.value END AS value,
    CASE WHEN c.id IS NULL THEN g.place ELSE c.place END AS place,
    CASE WHEN c.id IS NULL THEN g.sure ELSE 1 END AS sure,
    c.id IS NOT NULL AS corrected, g.value AS guessed, g.place AS guessed_place
FROM (SELECT p.id AS filing_id, g.* FROM visible_papers p JOIN guesses g ON g.tagging_id = p.tagging) g
FULL JOIN (SELECT * FROM current_corrections WHERE field <> 'text') c USING (filing_id, field);

CREATE TABLE review (
    home text PRIMARY KEY,
    through bigint NOT NULL DEFAULT 0,
    seen bigint NOT NULL DEFAULT 0
);
CREATE TABLE questions (
    filing_id bigint NOT NULL REFERENCES home_papers,
    field text NOT NULL,
    watermark bigint NOT NULL,
    PRIMARY KEY (filing_id, field)
);

CREATE TABLE rates (
    currency text NOT NULL,
    day date NOT NULL,
    rate double precision NOT NULL CHECK (rate > 0),
    PRIMARY KEY (currency, day)
);
CREATE TABLE estimates (
    filing_id bigint NOT NULL REFERENCES home_papers,
    currency text NOT NULL,
    dated date NOT NULL,
    day date NOT NULL,
    rate double precision NOT NULL,
    PRIMARY KEY (filing_id, currency, dated)
);

CREATE TABLE uploads (
    job text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    home text NOT NULL,
    created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE upload_parts (
    job text NOT NULL REFERENCES uploads,
    position integer NOT NULL,
    filing_id bigint REFERENCES home_papers,
    PRIMARY KEY (job, position)
);

-- With a collation of its own, because in a database with the locale C only a to z are letters.
CREATE FUNCTION searchable_words(content text) RETURNS tsvector IMMUTABLE PARALLEL SAFE LANGUAGE sql AS $$
    SELECT to_tsvector('english', regexp_replace(lower(content COLLATE pg_c_utf8), '[^[:alnum:]]+', ' ', 'g'))
$$;
-- Whether a Japanese or Chinese word in lower case stands in a text. Letters such as those of NTT can be a part of it.
CREATE FUNCTION holds(content text, word text) RETURNS boolean IMMUTABLE PARALLEL SAFE LANGUAGE sql AS $$
    SELECT strpos(CASE word WHEN upper(word COLLATE pg_c_utf8) THEN content ELSE lower(content COLLATE pg_c_utf8) END, word) > 0
$$;
ALTER TABLE pages ADD COLUMN words tsvector GENERATED ALWAYS AS (searchable_words(text)) STORED;
CREATE INDEX page_words ON pages USING gin (words);
-- Japanese and Chinese have no spaces between words, so a search looks through the text of these pages.
CREATE INDEX east_asian_pages ON pages (reading_id, number) WHERE text ~ '[぀-ヿ㐀-鿿𠀀-𲎯]';
CREATE INDEX guessed_words ON guesses USING gin (searchable_words(value));
CREATE INDEX corrected_words ON corrections USING gin (searchable_words(value));
