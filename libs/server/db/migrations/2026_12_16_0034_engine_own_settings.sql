-- spy4x/ringmaster-next#203: what a tick with a live project decides on instead of the mirror,
-- whose copies stop changing once the old engine is off (docs/engine-queue.md).

-- The new engine's own pause: a row means paused. One row at most.
CREATE TABLE engine_pause (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    reason TEXT NOT NULL CHECK (reason <> ''),
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The new engine's own usage reading, in percent. One row at most.
CREATE TABLE engine_usage (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    session INT4 NOT NULL,
    weekly INT4 NOT NULL,
    read_at TIMESTAMPTZ(3) NOT NULL
);
