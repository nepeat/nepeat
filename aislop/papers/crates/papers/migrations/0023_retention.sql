CREATE TABLE purged_papers (
    filing_id bigint PRIMARY KEY,
    removed_on date NOT NULL,
    files bigint NOT NULL CHECK (files >= 0)
);

CREATE TABLE original_paths (
    sha256 text PRIMARY KEY,
    generation bigint NOT NULL CHECK (generation > 0)
);

CREATE TABLE retired_originals (
    sha256 text NOT NULL,
    generation bigint NOT NULL CHECK (generation >= 0),
    PRIMARY KEY (sha256, generation)
);
