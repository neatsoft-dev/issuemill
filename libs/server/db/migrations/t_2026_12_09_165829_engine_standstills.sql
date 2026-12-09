-- spy4x/issuemill#876: the stretches in which a group stood still, with work queued, room under its
-- daily limit and no lead run started (docs/engine-queue.md, "Standstill pushes"). The dispatcher
-- opens and ends them; the Now page (#919) and the daily digest (#920) read them.

-- One row per stretch: `started_at` is the first pass that saw it, `ended_at` the first that did not.
CREATE TABLE engine_standstills (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    CONSTRAINT engine_standstills_order CHECK (ended_at IS NULL OR ended_at >= started_at)
);

-- At most one open stretch per group, so two dispatchers at once cannot open two.
CREATE UNIQUE INDEX engine_standstills_one_open ON engine_standstills (group_id)
    WHERE ended_at IS NULL;
CREATE INDEX engine_standstills_by_time ON engine_standstills (started_at);

-- Each cause of a stretch, in the order it began. `key` is the text with its digits normalised, so
-- "2 of 3 lead runs" and "3 of 3 lead runs" are one cause; `pushed_at` is when its push went out.
CREATE TABLE engine_standstill_causes (
    id UUID PRIMARY KEY,
    standstill_id UUID NOT NULL REFERENCES engine_standstills(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    text TEXT NOT NULL,
    began_at TIMESTAMPTZ(3) NOT NULL,
    pushed_at TIMESTAMPTZ(3),
    CONSTRAINT engine_standstill_causes_text_check CHECK (char_length(text) <= 500)
);

CREATE INDEX engine_standstill_causes_by_stretch ON engine_standstill_causes (standstill_id, began_at);
