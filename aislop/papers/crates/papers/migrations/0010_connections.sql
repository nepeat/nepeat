-- What an assistant may send or fetch once. The address is the same for all of them, and the ticket goes into a header.
CREATE TABLE tickets (
    -- The upload that comes of it has the same one.
    job text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    home text NOT NULL,
    -- One of sign_in_connections. The sign-in makes its tables by itself, after these.
    connection bigint NOT NULL,
    -- The file that goes out. Without it, one comes in.
    filing_id bigint REFERENCES home_papers,
    ticket_hash bytea NOT NULL UNIQUE,
    made_at timestamptz NOT NULL DEFAULT now(),
    taken_at timestamptz,
    bytes bigint NOT NULL DEFAULT 0
);
CREATE INDEX tickets_of ON tickets (connection, made_at);

-- The name of the connection that an upload came through.
ALTER TABLE uploads ADD COLUMN through text;
