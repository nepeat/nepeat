CREATE TABLE new_print_jobs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  request       TEXT NOT NULL UNIQUE,
  thing_id      TEXT REFERENCES things(id),
  length        INTEGER NOT NULL,
  picture       TEXT NOT NULL,
  sent_by       INTEGER NOT NULL REFERENCES users(id),
  state         TEXT NOT NULL DEFAULT 'waiting'
                CHECK (state IN ('waiting', 'printing', 'printed', 'failed', 'unclear', 'cancelled')),
  problem       TEXT,
  attempt       INTEGER NOT NULL DEFAULT 1,
  computer      TEXT REFERENCES print_computers(id),
  page          TEXT,
  created_at    INTEGER NOT NULL,
  asked_at      INTEGER NOT NULL,
  changed_at    INTEGER NOT NULL,
  consumable_id TEXT REFERENCES things(id),
  pole          INTEGER NOT NULL DEFAULT 0 CHECK (pole IN (0, 1)),
  printer_id    INTEGER NOT NULL DEFAULT 1 REFERENCES printers(id),
  sticker_id    INTEGER REFERENCES printers(id),
  label_serial  TEXT,
  custom_label  TEXT,
  CHECK ((thing_id IS NOT NULL) + (sticker_id IS NOT NULL) + (custom_label IS NOT NULL) = 1),
  CHECK (sticker_id IS NULL OR (pole = 0 AND consumable_id IS NULL)),
  CHECK (custom_label IS NULL OR (pole = 0 AND consumable_id IS NULL AND label_serial IS NULL))
);
INSERT INTO new_print_jobs SELECT *, NULL FROM print_jobs;
UPDATE sqlite_sequence SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'print_jobs')
WHERE name = 'new_print_jobs' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'print_jobs');
DROP TABLE print_jobs;
ALTER TABLE new_print_jobs RENAME TO print_jobs;
CREATE INDEX idx_print_jobs_state ON print_jobs(state);
CREATE INDEX idx_print_jobs_printer ON print_jobs(printer_id, state, id);
