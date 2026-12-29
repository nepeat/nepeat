-- The lines of a bill or a receipt, as the tagger took it apart. Amounts count the currency's smallest unit.
CREATE TABLE bills (
    tagging_id bigint PRIMARY KEY REFERENCES taggings,
    -- Empty when the paper does not say which. The amounts are hundredths then.
    currency text,
    -- What the paper says that the lines come to, and where.
    total bigint,
    total_place jsonb,
    -- How much more the lines come to. Only with 0 and a currency the bill is sure.
    difference bigint,
    -- Where rows are in which no amount was found, when the lines do not come to the total.
    unread jsonb NOT NULL
);

CREATE TABLE bill_lines (
    tagging_id bigint NOT NULL REFERENCES bills,
    -- In the order of the paper, from 1.
    number integer NOT NULL,
    kind text NOT NULL CHECK (kind IN ('item', 'discount', 'shipping', 'tax', 'fee')),
    name text NOT NULL,
    quantity text,
    unit_price bigint,
    amount bigint NOT NULL,
    place jsonb NOT NULL,
    amount_place jsonb NOT NULL,
    PRIMARY KEY (tagging_id, number)
);
