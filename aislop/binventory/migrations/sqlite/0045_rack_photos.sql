CREATE TABLE rack_photos (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id      TEXT NOT NULL UNIQUE REFERENCES files(id) ON DELETE CASCADE,
  actor         INTEGER NOT NULL REFERENCES users(id),
  through_event INTEGER NOT NULL,
  layout        TEXT NOT NULL,
  moves         TEXT NOT NULL
);
