CREATE TABLE arranged_tagging (
    filing_id bigint PRIMARY KEY REFERENCES home_papers,
    request_id text NOT NULL UNIQUE DEFAULT gen_random_uuid()::text,
    retry_since timestamptz,
    finished_at timestamptz,
    tagger text,
    version text
);

INSERT INTO arranged_tagging(filing_id)
SELECT id FROM home_papers WHERE paper_id IS NULL;
