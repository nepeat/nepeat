-- The file of an invoice that waits belongs to no order yet.
ALTER TABLE order_files ALTER COLUMN order_id DROP NOT NULL;

CREATE TABLE sent_invoices (
  paper        TEXT COLLATE pg_c_utf8 PRIMARY KEY NOT NULL,
  title        TEXT COLLATE pg_c_utf8 NOT NULL,
  kind         TEXT NOT NULL,
  draft        TEXT NOT NULL,
  file_id      TEXT COLLATE pg_c_utf8 REFERENCES order_files(id) ON DELETE SET NULL,
  file_hash    TEXT NOT NULL,
  order_id     BIGINT REFERENCES orders(id) ON DELETE CASCADE,
  sent_by      BIGINT NOT NULL,
  sent_at      BIGINT NOT NULL,
  dismissed_at BIGINT
);
CREATE INDEX sent_invoices_file ON sent_invoices(file_id);
CREATE INDEX sent_invoices_order ON sent_invoices(order_id);
