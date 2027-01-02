-- The day on which the email that a file came in was sent. Each home has its own, and it is never the date on the paper.
CREATE TABLE email_days (
    filing_id bigint PRIMARY KEY REFERENCES home_papers ON DELETE CASCADE,
    day date NOT NULL,
    -- The correction that filled it in. Empty when it came together with the file.
    batch text
);
CREATE INDEX email_days_by_batch ON email_days (batch) WHERE batch IS NOT NULL;
-- Photos of one paper are put together after the answer, so the day waits here.
CREATE TABLE upload_emails (
    job text PRIMARY KEY REFERENCES uploads ON DELETE CASCADE,
    day date NOT NULL
);
