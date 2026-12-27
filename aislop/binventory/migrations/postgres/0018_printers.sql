CREATE TABLE print_daemons (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name         TEXT NOT NULL,
  key_hash     TEXT UNIQUE,
  last_seen_at BIGINT
);

CREATE TABLE printers (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          TEXT NOT NULL,
  daemon_id     BIGINT REFERENCES print_daemons(id),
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
  last_seen_at  BIGINT,
  CHECK ((kind = 'zebra' AND media = '2x1') OR
         (kind = 'signmaker' AND media = 'tape' AND dpi = 203 AND serial_number IS NULL)),
  CHECK ((connection = 'browser' AND id = 1 AND kind = 'signmaker' AND daemon_id IS NULL) OR
         (connection <> 'browser' AND daemon_id IS NOT NULL)),
  CHECK ((connection = 'network' AND kind = 'zebra' AND address IS NOT NULL AND port IS NOT NULL AND port = 9100) OR
         (connection <> 'network' AND address IS NULL AND port IS NULL))
);
INSERT INTO printers (name, kind, connection, dpi, media)
VALUES ('SignMaker · WebUSB', 'signmaker', 'browser', 203, 'tape');

ALTER TABLE users ADD COLUMN last_printer_id BIGINT REFERENCES printers(id);
ALTER TABLE print_jobs
  ALTER COLUMN thing DROP NOT NULL,
  ALTER COLUMN thing_id DROP NOT NULL,
  ADD COLUMN printer_id BIGINT NOT NULL DEFAULT 1 REFERENCES printers(id),
  ADD COLUMN sticker_id BIGINT REFERENCES printers(id),
  ADD CONSTRAINT print_subject CHECK ((thing_id IS NULL) <> (sticker_id IS NULL)),
  ADD CONSTRAINT print_sticker CHECK (sticker_id IS NULL OR (pole = 0 AND consumable_id IS NULL));
CREATE INDEX idx_print_jobs_printer ON print_jobs(printer_id, state, id);
