CREATE TABLE pick_lists (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       TEXT NOT NULL,
  created_by BIGINT NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL,
  closed_at  BIGINT,
  revision   BIGINT NOT NULL DEFAULT 1
);

CREATE TABLE pick_entries (
  list_id    BIGINT NOT NULL REFERENCES pick_lists(id),
  thing_id   TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES things(id),
  requested  BIGINT NOT NULL CHECK (requested > 0),
  gathered   BIGINT NOT NULL DEFAULT 0 CHECK (gathered BETWEEN 0 AND requested),
  marked_by  BIGINT REFERENCES users(id),
  marked_at  BIGINT,
  revision   BIGINT NOT NULL,
  PRIMARY KEY (list_id, thing_id),
  CHECK ((marked_by IS NULL) = (marked_at IS NULL)),
  CHECK (gathered = 0 OR marked_by IS NOT NULL)
);
CREATE INDEX idx_pick_entries_thing ON pick_entries(thing_id);

CREATE TABLE pick_finishes (
  list_id    BIGINT NOT NULL REFERENCES pick_lists(id),
  revision   BIGINT NOT NULL,
  actor      BIGINT NOT NULL REFERENCES users(id),
  at         BIGINT NOT NULL,
  summary    TEXT NOT NULL,
  receipt    TEXT NOT NULL,
  PRIMARY KEY (list_id, revision)
);
