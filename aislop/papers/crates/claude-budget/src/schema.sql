CREATE TABLE IF NOT EXISTS claude_budget (
    utc_month date PRIMARY KEY,
    nanodollars bigint NOT NULL CHECK (nanodollars >= 0)
);

CREATE TABLE IF NOT EXISTS claude_requests (
    request_id uuid PRIMARY KEY,
    sends integer NOT NULL DEFAULT 1,
    sent_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE claude_requests ADD COLUMN IF NOT EXISTS single_send boolean NOT NULL DEFAULT false;
