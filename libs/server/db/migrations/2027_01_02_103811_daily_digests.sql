-- Group-scoped calendar-day digest records computed without an AI model call.
CREATE TABLE daily_digests (
    engine_date DATE NOT NULL,
    group_id UUID NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    window_start TIMESTAMPTZ(3) NOT NULL,
    window_end TIMESTAMPTZ(3) NOT NULL,
    generated_at TIMESTAMPTZ(3) NOT NULL,
    record JSONB NOT NULL,
    PRIMARY KEY (engine_date, group_id),
    CHECK (window_end > window_start)
);

CREATE INDEX daily_digests_by_group_date ON daily_digests (group_id, engine_date DESC);
