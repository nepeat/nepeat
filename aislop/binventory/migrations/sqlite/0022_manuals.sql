CREATE TABLE manual_products (
  manual_id TEXT NOT NULL REFERENCES things(id) ON DELETE CASCADE,
  product   INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  PRIMARY KEY (manual_id, product)
);
CREATE INDEX idx_manual_products_product ON manual_products(product);

CREATE TABLE manual_things (
  manual_id TEXT NOT NULL REFERENCES things(id) ON DELETE CASCADE,
  thing_id  TEXT NOT NULL REFERENCES things(id) ON DELETE CASCADE,
  PRIMARY KEY (manual_id, thing_id),
  CHECK (manual_id <> thing_id)
);
CREATE INDEX idx_manual_things_thing ON manual_things(thing_id);
