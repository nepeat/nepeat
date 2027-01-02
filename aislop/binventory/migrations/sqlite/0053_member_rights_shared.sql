-- 1 for a member who looks, moves, counts and lends, and changes nothing else. Empty for everybody who may change things.
ALTER TABLE members ADD COLUMN is_restricted INTEGER;
-- What the person who accepts the invite becomes.
ALTER TABLE invites ADD COLUMN is_restricted INTEGER;
