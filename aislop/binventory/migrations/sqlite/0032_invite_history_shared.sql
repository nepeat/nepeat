ALTER TABLE invites ADD COLUMN sealed_code TEXT;
ALTER TABLE invites ADD COLUMN created_at INTEGER;
CREATE INDEX idx_invites_household ON invites(household_id, id);
