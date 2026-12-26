ALTER TABLE things ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE things ADD COLUMN sold_currency TEXT NOT NULL DEFAULT 'USD';

CREATE TABLE orders (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  seller           TEXT COLLATE pg_c_utf8,
  order_number     TEXT COLLATE pg_c_utf8,
  purchase_date    TEXT,
  payment_date     TEXT,
  billing_address  TEXT COLLATE pg_c_utf8,
  shipping_address TEXT COLLATE pg_c_utf8,
  currency         TEXT,
  tax_minor        BIGINT,
  shipping_minor   BIGINT,
  total_minor      BIGINT,
  created_at       BIGINT NOT NULL
);

CREATE TABLE order_fees (
  order_id     BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  position     BIGINT NOT NULL,
  name         TEXT COLLATE pg_c_utf8 NOT NULL,
  amount_minor BIGINT NOT NULL,
  PRIMARY KEY (order_id, position)
);

CREATE TABLE order_lines (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  position    BIGINT NOT NULL,
  description TEXT COLLATE pg_c_utf8 NOT NULL,
  quantity    BIGINT NOT NULL,
  unit_minor  BIGINT,
  line_minor  BIGINT,
  product     BIGINT REFERENCES products(id) ON DELETE SET NULL
);
CREATE INDEX idx_order_lines_order ON order_lines(order_id);
CREATE INDEX idx_order_lines_product ON order_lines(product);

CREATE TABLE arrivals (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  line       BIGINT NOT NULL REFERENCES order_lines(id) ON DELETE CASCADE,
  thing      TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES things(code),
  quantity   BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_arrivals_line ON arrivals(line);
CREATE INDEX idx_arrivals_thing ON arrivals(thing);

CREATE TABLE order_files (
  id           TEXT COLLATE pg_c_utf8 PRIMARY KEY,
  order_id     BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         BIGINT NOT NULL,
  created_at   BIGINT NOT NULL
);
CREATE INDEX idx_order_files_order ON order_files(order_id);
