ALTER TABLE things ADD COLUMN stock_lots TEXT COLLATE pg_c_utf8;
ALTER TABLE things ADD COLUMN food INTEGER NOT NULL DEFAULT 0 CHECK (food IN (0, 1));
CREATE INDEX idx_things_with_lots ON things(id) WHERE stock_lots IS NOT NULL;

ALTER TABLE events ADD COLUMN restores BIGINT REFERENCES events(id);
CREATE UNIQUE INDEX idx_events_restores ON events(restores) WHERE restores IS NOT NULL;
CREATE INDEX idx_events_disposals ON events(id) WHERE type IN ('discarded', 'restored');
