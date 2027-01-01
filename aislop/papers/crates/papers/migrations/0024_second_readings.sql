CREATE TABLE second_readings (
    filing_id bigint NOT NULL REFERENCES home_papers ON DELETE CASCADE,
    tagging_id bigint NOT NULL REFERENCES taggings ON DELETE CASCADE,
    request_id text NOT NULL DEFAULT gen_random_uuid()::text,
    due_at timestamptz DEFAULT now(),
    answer jsonb,
    PRIMARY KEY (filing_id, tagging_id)
);

CREATE INDEX second_readings_due ON second_readings (due_at) WHERE due_at IS NOT NULL;
CREATE INDEX second_readings_of_tagging ON second_readings (tagging_id);
