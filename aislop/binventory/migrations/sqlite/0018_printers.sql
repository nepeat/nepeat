CREATE TABLE print_daemons (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  key_hash     TEXT UNIQUE,
  last_seen_at INTEGER
);

CREATE TABLE printers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  daemon_id     INTEGER REFERENCES print_daemons(id),
  kind          TEXT NOT NULL CHECK (kind IN ('signmaker', 'zebra')),
  connection    TEXT NOT NULL CHECK (connection IN ('browser', 'usb', 'network')),
  address       TEXT UNIQUE,
  port          INTEGER,
  serial_number TEXT UNIQUE,
  zebra_state   TEXT,
  dpi           INTEGER NOT NULL CHECK (dpi IN (203, 300)),
  media         TEXT NOT NULL CHECK (media IN ('tape', '2x1')),
  problem       TEXT,
  battery       INTEGER CHECK (battery BETWEEN 0 AND 100),
  last_seen_at  INTEGER,
  CHECK ((kind = 'zebra' AND media = '2x1') OR
         (kind = 'signmaker' AND media = 'tape' AND dpi = 203 AND serial_number IS NULL)),
  CHECK ((connection = 'browser' AND id = 1 AND kind = 'signmaker' AND daemon_id IS NULL) OR
         (connection <> 'browser' AND daemon_id IS NOT NULL)),
  CHECK ((connection = 'network' AND kind = 'zebra' AND address IS NOT NULL AND port IS NOT NULL AND port = 9100) OR
         (connection <> 'network' AND address IS NULL AND port IS NULL))
);
INSERT INTO printers (name, kind, connection, dpi, media)
VALUES ('SignMaker · WebUSB', 'signmaker', 'browser', 203, 'tape');

ALTER TABLE users ADD COLUMN last_printer_id INTEGER REFERENCES printers(id);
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
  CHECK ((thing_id IS NULL) <> (sticker_id IS NULL)),
  CHECK (sticker_id IS NULL OR (pole = 0 AND consumable_id IS NULL))
);
INSERT INTO new_print_jobs (id, request, thing_id, length, picture, sent_by, state, problem, attempt, computer, page,
                            created_at, asked_at, changed_at, consumable_id, pole)
SELECT id, request, thing_id, length, picture, sent_by, state, problem, attempt, computer, page,
       created_at, asked_at, changed_at, consumable_id, pole FROM print_jobs;
UPDATE sqlite_sequence SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'print_jobs')
WHERE name = 'new_print_jobs' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'print_jobs');
DROP TABLE print_jobs;
ALTER TABLE new_print_jobs RENAME TO print_jobs;
CREATE INDEX idx_print_jobs_state ON print_jobs(state);
CREATE INDEX idx_print_jobs_printer ON print_jobs(printer_id, state, id);
