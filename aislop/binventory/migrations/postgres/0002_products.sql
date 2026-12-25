CREATE TABLE vendors (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       TEXT COLLATE pg_c_utf8 NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX idx_vendors_name ON vendors(lower(name));

CREATE TABLE products (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vendor     BIGINT REFERENCES vendors(id),
  name       TEXT COLLATE pg_c_utf8 NOT NULL,
  model      TEXT COLLATE pg_c_utf8 NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL
);
CREATE INDEX idx_products_vendor ON products(vendor);

CREATE TABLE part_numbers (
  product BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  value   TEXT COLLATE pg_c_utf8 NOT NULL,
  plain   TEXT COLLATE pg_c_utf8 NOT NULL,
  PRIMARY KEY (product, plain)
);
CREATE INDEX idx_part_numbers_plain ON part_numbers(plain);

ALTER TABLE things ADD COLUMN product BIGINT REFERENCES products(id);
CREATE INDEX idx_things_product ON things(product);

CREATE TABLE identifiers (
  thing TEXT COLLATE pg_c_utf8 NOT NULL REFERENCES things(code),
  value TEXT COLLATE pg_c_utf8 NOT NULL,
  plain TEXT COLLATE pg_c_utf8 NOT NULL,
  PRIMARY KEY (thing, plain)
);
CREATE INDEX idx_identifiers_plain ON identifiers(plain);
