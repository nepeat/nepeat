-- One for each different file.
CREATE TABLE papers (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- The name of the original in the file store.
    sha256 text NOT NULL UNIQUE,
    arrived_at timestamptz NOT NULL DEFAULT now(),
    -- Readings and guesses from before these are out of date. `papers again` moves them.
    read_after timestamptz NOT NULL DEFAULT '-infinity',
    tag_after timestamptz NOT NULL DEFAULT '-infinity',
    -- How many pages it has and which of them are pictures, so that a long file is looked through once.
    look jsonb,
    looked_at timestamptz
);

-- Readings, guesses and corrections are only ever added.
CREATE TABLE readings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    paper_id bigint NOT NULL REFERENCES papers,
    reader text NOT NULL,
    version text NOT NULL,
    total integer NOT NULL,
    started_at timestamptz NOT NULL,
    -- Empty while a long file is read part by part.
    finished_at timestamptz,
    -- The reader changed in the middle, and another reading began from the first page.
    abandoned boolean NOT NULL DEFAULT false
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
    -- When the tagger was asked. The answer can come later than one that was asked for after it.
    made_at timestamptz NOT NULL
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
    -- Whose paper it is. Another home can have the same file and say something else.
    home text NOT NULL,
    field text NOT NULL,
    -- Empty when the paper has no such value.
    value text,
    place jsonb,
    made_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX corrections_of_paper ON corrections (paper_id, home, field, id);
