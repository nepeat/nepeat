CREATE TABLE redaction_rules (
    login_id bigint PRIMARY KEY,
    revision integer NOT NULL DEFAULT 0,
    rules jsonb NOT NULL DEFAULT 'null',
    appearance jsonb,
    unlocked integer NOT NULL DEFAULT 0,
    gamification boolean NOT NULL DEFAULT true
);
