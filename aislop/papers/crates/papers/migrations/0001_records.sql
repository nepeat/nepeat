-- One for each different file, whatever Paperless calls it.
CREATE TABLE papers (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sha256 text NOT NULL UNIQUE,
    arrived_at timestamptz NOT NULL DEFAULT now(),
    -- Readings and guesses from before these are out of date. `papers again` moves them.
    read_after timestamptz NOT NULL DEFAULT '-infinity',
    tag_after timestamptz NOT NULL DEFAULT '-infinity'
);

-- Readings, guesses and corrections are only ever added.
CREATE TABLE readings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    paper_id bigint NOT NULL REFERENCES papers,
    reader text NOT NULL,
    version text NOT NULL,
    total integer NOT NULL,
    thumbnail bytea,
    started_at timestamptz NOT NULL DEFAULT now(),
    -- Empty while a long file is read part by part.
    finished_at timestamptz
);
CREATE INDEX readings_of_paper ON readings (paper_id, id);

CREATE TABLE pages (
    reading_id bigint NOT NULL REFERENCES readings,
    number integer NOT NULL,
    text text NOT NULL,
    layout jsonb NOT NULL,
    PRIMARY KEY (reading_id, number)
);

CREATE TABLE taggings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reading_id bigint NOT NULL REFERENCES readings,
    tagger text NOT NULL,
    version text NOT NULL,
    made_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX taggings_of_reading ON taggings (reading_id, id);

CREATE TABLE guesses (
    tagging_id bigint NOT NULL REFERENCES taggings,
    field text NOT NULL,
    state text NOT NULL CHECK (state IN ('found', 'none', 'missing')),
    value text,
    sure real NOT NULL,
    place jsonb,
    PRIMARY KEY (tagging_id, field)
);

-- What a person said. The newest one for a field wins over every guess, also over later ones.
CREATE TABLE corrections (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    paper_id bigint NOT NULL REFERENCES papers,
    field text NOT NULL,
    -- Empty when the paper has no such value.
    value text,
    place jsonb,
    source text NOT NULL CHECK (source IN ('app', 'paperless')),
    made_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX corrections_of_paper ON corrections (paper_id, field, id);

-- The same file can be in Paperless more than once.
CREATE TABLE documents (
    paperless_id integer PRIMARY KEY,
    paper_id bigint REFERENCES papers,
    -- As Paperless last told it. Another value there means that a person changed something.
    modified text,
    -- What we asked it to take, and what it then had. It may keep another form of a value, such as a cut title.
    asked jsonb NOT NULL DEFAULT '{}',
    written jsonb NOT NULL DEFAULT '{}',
    written_text text,
    seen_at timestamptz NOT NULL DEFAULT now(),
    gone_at timestamptz
);
CREATE INDEX documents_of_paper ON documents (paper_id);
