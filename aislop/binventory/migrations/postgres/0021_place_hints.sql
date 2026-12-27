CREATE TABLE place_hints (
  thing_id     TEXT COLLATE pg_c_utf8 PRIMARY KEY REFERENCES things(id),
  revision     TEXT NOT NULL,
  note         TEXT COLLATE pg_c_utf8 NOT NULL,
  empty        INTEGER NOT NULL CHECK (empty IN (0, 1)),
  at           BIGINT NOT NULL,
  actor        BIGINT NOT NULL REFERENCES users(id),
  photo_id     TEXT COLLATE pg_c_utf8 UNIQUE,
  content_type TEXT,
  size         BIGINT,
  photo_at     BIGINT,
  photo_actor  BIGINT REFERENCES users(id),
  CHECK (CASE WHEN empty = 1 THEN note = '' AND photo_id IS NULL
              ELSE note <> '' OR photo_id IS NOT NULL END),
  CHECK (photo_id IS NULL OR (content_type IS NOT NULL AND size IS NOT NULL AND
                              photo_at IS NOT NULL AND photo_actor IS NOT NULL))
);
