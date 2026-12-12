-- A pending creation remains reserved if a worker loses Discord's response.
-- A later /house bind can explicitly adopt the thread after the lease expires.
CREATE TABLE listing_enrollments (
  listing_key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  thread_id TEXT UNIQUE,
  started_at INTEGER NOT NULL
);
