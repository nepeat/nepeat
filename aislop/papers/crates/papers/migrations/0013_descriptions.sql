ALTER TABLE home_papers ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE decisions ADD COLUMN description_before text;
CREATE INDEX description_words ON home_papers USING gin (searchable_words(description))
    WHERE state='active' AND description<>'';
