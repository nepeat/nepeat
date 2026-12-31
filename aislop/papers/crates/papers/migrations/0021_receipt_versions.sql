CREATE TABLE receipt_versions (
    scan bigint PRIMARY KEY REFERENCES home_papers,
    digital bigint NOT NULL UNIQUE REFERENCES home_papers,
    CHECK (scan <> digital)
);
