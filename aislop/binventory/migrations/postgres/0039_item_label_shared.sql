ALTER TABLE households ADD COLUMN item_label TEXT NOT NULL DEFAULT 'serial' CHECK (item_label IN ('serial', 'id'));
