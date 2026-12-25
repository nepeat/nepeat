CREATE TABLE vendors (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_vendors_name ON vendors(name COLLATE NOCASE);

CREATE TABLE products (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor     INTEGER REFERENCES vendors(id),
  name       TEXT NOT NULL,
  model      TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_products_vendor ON products(vendor);

CREATE TABLE part_numbers (
  product INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  value   TEXT NOT NULL,
  plain   TEXT NOT NULL,
  PRIMARY KEY (product, plain)
);
CREATE INDEX idx_part_numbers_plain ON part_numbers(plain);

ALTER TABLE things ADD COLUMN product INTEGER REFERENCES products(id);
CREATE INDEX idx_things_product ON things(product);

CREATE TABLE identifiers (
  thing TEXT NOT NULL REFERENCES things(code),
  value TEXT NOT NULL,
  plain TEXT NOT NULL,
  PRIMARY KEY (thing, plain)
);
CREATE INDEX idx_identifiers_plain ON identifiers(plain);
