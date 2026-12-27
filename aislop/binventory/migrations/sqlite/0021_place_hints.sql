CREATE TABLE place_hints (
  thing_id     TEXT PRIMARY KEY NOT NULL REFERENCES things(id),
  revision     TEXT NOT NULL,
  note         TEXT NOT NULL,
  empty        INTEGER NOT NULL CHECK (empty IN (0, 1)),
  at           INTEGER NOT NULL,
  actor        INTEGER NOT NULL REFERENCES users(id),
  photo_id     TEXT UNIQUE,
  content_type TEXT,
  size         INTEGER,
  photo_at     INTEGER,
  photo_actor  INTEGER REFERENCES users(id),
  CHECK (CASE WHEN empty = 1 THEN note = '' AND photo_id IS NULL
              ELSE note <> '' OR photo_id IS NOT NULL END),
  CHECK (photo_id IS NULL OR (content_type IS NOT NULL AND size IS NOT NULL AND
                              photo_at IS NOT NULL AND photo_actor IS NOT NULL))
);
