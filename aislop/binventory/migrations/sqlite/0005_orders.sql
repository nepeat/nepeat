ALTER TABLE things ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE things ADD COLUMN sold_currency TEXT NOT NULL DEFAULT 'USD';

CREATE TABLE orders (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  seller           TEXT,
  order_number     TEXT,
  purchase_date    TEXT,
  payment_date     TEXT,
  billing_address  TEXT,
  shipping_address TEXT,
  currency         TEXT,
  tax_minor        INTEGER,
  shipping_minor   INTEGER,
  total_minor      INTEGER,
  created_at       INTEGER NOT NULL
);

CREATE TABLE order_fees (
  order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL,
  name         TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  PRIMARY KEY (order_id, position)
);

CREATE TABLE order_lines (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  description TEXT NOT NULL,
  quantity    INTEGER NOT NULL,
  unit_minor  INTEGER,
  line_minor  INTEGER,
  product     INTEGER REFERENCES products(id) ON DELETE SET NULL
);
CREATE INDEX idx_order_lines_order ON order_lines(order_id);
CREATE INDEX idx_order_lines_product ON order_lines(product);

CREATE TABLE arrivals (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  line       INTEGER NOT NULL REFERENCES order_lines(id) ON DELETE CASCADE,
  thing      TEXT NOT NULL REFERENCES things(code),
  quantity   INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_arrivals_line ON arrivals(line);
CREATE INDEX idx_arrivals_thing ON arrivals(thing);

CREATE TABLE order_files (
  id           TEXT PRIMARY KEY,
  order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_order_files_order ON order_files(order_id);
