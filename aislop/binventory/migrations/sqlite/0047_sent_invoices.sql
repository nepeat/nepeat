-- The file of an invoice that waits belongs to no order yet. SQLite cannot change that in place.
CREATE TABLE new_order_files (
  id           TEXT PRIMARY KEY,
  order_id     INTEGER REFERENCES orders(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);
INSERT INTO new_order_files (id, order_id, name, content_type, size, created_at)
  SELECT id, order_id, name, content_type, size, created_at FROM order_files;
DROP TABLE order_files;
ALTER TABLE new_order_files RENAME TO order_files;
CREATE INDEX idx_order_files_order ON order_files(order_id);

CREATE TABLE sent_invoices (
  paper        TEXT PRIMARY KEY NOT NULL,
  title        TEXT NOT NULL,
  kind         TEXT NOT NULL,
  draft        TEXT NOT NULL,
  file_id      TEXT REFERENCES order_files(id) ON DELETE SET NULL,
  file_hash    TEXT NOT NULL,
  order_id     INTEGER REFERENCES orders(id) ON DELETE CASCADE,
  sent_by      INTEGER NOT NULL,
  sent_at      INTEGER NOT NULL,
  dismissed_at INTEGER
);
CREATE INDEX sent_invoices_file ON sent_invoices(file_id);
CREATE INDEX sent_invoices_order ON sent_invoices(order_id);
