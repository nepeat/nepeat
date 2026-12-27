ALTER TABLE orders ADD COLUMN return_by TEXT;
CREATE INDEX idx_orders_return_by ON orders(return_by) WHERE return_by IS NOT NULL;

CREATE TABLE return_checks (
  arrival    INTEGER PRIMARY KEY REFERENCES arrivals(id) ON DELETE CASCADE,
  result     TEXT NOT NULL CHECK (result IN ('untested', 'passed', 'problem')),
  note       TEXT,
  actor      INTEGER NOT NULL REFERENCES users(id),
  checked_at INTEGER NOT NULL,
  CHECK ((result = 'problem') = (note IS NOT NULL))
);
