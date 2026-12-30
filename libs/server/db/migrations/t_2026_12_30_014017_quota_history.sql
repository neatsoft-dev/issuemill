-- The name whose quota an account on offer shares, and seven days of weekly quota readings per
-- subscription and model pool (docs/queue-dispatch.md, "Quota history").
ALTER TABLE engine_accounts ADD COLUMN quota_primary TEXT
    CHECK (quota_primary ~ '^[a-z0-9][a-z0-9-]{0,39}$');

CREATE TABLE engine_quota_history (
    provider INT2 NOT NULL CHECK (provider BETWEEN 1 AND 3),
    subscription TEXT NOT NULL,
    pool TEXT NOT NULL,
    first_at TIMESTAMPTZ(3) NOT NULL,
    last_at TIMESTAMPTZ(3) NOT NULL,
    percent INT4 NOT NULL CHECK (percent >= 0),
    resets_at TIMESTAMPTZ(3),
    source INT2 NOT NULL,
    refill BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (provider, subscription, pool, first_at),
    CHECK (last_at >= first_at)
);
