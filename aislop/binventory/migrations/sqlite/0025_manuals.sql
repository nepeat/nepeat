CREATE TABLE thing_manuals (
  thing_id  TEXT NOT NULL REFERENCES things(id),
  manual_id TEXT NOT NULL REFERENCES things(id),
  PRIMARY KEY (thing_id, manual_id),
  CHECK (thing_id <> manual_id)
);
CREATE INDEX idx_thing_manuals_manual ON thing_manuals(manual_id);

CREATE TABLE product_manuals (
  product   INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  manual_id TEXT NOT NULL REFERENCES things(id),
  PRIMARY KEY (product, manual_id)
);
CREATE INDEX idx_product_manuals_manual ON product_manuals(manual_id);
