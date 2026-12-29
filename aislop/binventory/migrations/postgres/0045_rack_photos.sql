CREATE TABLE rack_photos (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  photo_id      TEXT COLLATE pg_c_utf8 NOT NULL UNIQUE REFERENCES files(id) ON DELETE CASCADE,
  actor         BIGINT NOT NULL REFERENCES users(id),
  through_event BIGINT NOT NULL,
  layout        TEXT NOT NULL,
  moves         TEXT NOT NULL
);
