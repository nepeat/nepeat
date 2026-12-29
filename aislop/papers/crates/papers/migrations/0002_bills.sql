-- The lines of a bill or a receipt, as the tagger took it apart. Amounts count the currency's smallest unit.
CREATE TABLE bills (
    tagging_id bigint PRIMARY KEY REFERENCES taggings,
    -- Empty when the paper speaks for two. The amounts are hundredths then.
    currency text,
    -- What the paper says that the lines come to, and where.
    total bigint,
    total_place jsonb,
    -- How much more the lines come to.
    difference bigint,
    -- Where rows are in which no amount was found, when the lines do not come to the total.
    unread jsonb NOT NULL,
    -- Whether the tagger vouches for the lines. Rules never do.
    sure boolean NOT NULL
);

-- One for each line of a bill on a paper, whichever tagging found it. A line at the same place in a later tagging is the
-- same one, so what a person says about a line can point here and outlives another reading.
CREATE TABLE lines (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    paper_id bigint NOT NULL REFERENCES papers,
    -- Where it stood when it was first found: the whole line and its amount.
    place jsonb NOT NULL,
    amount_place jsonb NOT NULL
);
CREATE INDEX lines_of_paper ON lines (paper_id, id);

CREATE TABLE bill_lines (
    tagging_id bigint NOT NULL REFERENCES bills,
    -- In the order of the paper, from 1.
    number integer NOT NULL,
    line_id bigint NOT NULL REFERENCES lines,
    kind text NOT NULL CHECK (kind IN ('item', 'discount', 'shipping', 'tax', 'fee')),
    name text NOT NULL,
    quantity text,
    unit_price bigint,
    amount bigint NOT NULL,
    place jsonb NOT NULL,
    amount_place jsonb NOT NULL,
    PRIMARY KEY (tagging_id, number),
    UNIQUE (tagging_id, line_id)
);
