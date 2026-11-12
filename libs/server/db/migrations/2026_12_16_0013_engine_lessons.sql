-- spy4x/ringmaster#183: the new engine's lessons (docs/engine-lessons.md), what a run or the owner
-- learned about the flow, the retro's input. Shaped like the mirrored `engine_lessons`, which the
-- mirror keeps owning until the handover.

CREATE TABLE lessons (
    id UUID PRIMARY KEY,
    -- The run that recorded it; NULL for a lesson from outside a run.
    run_id UUID REFERENCES runs (id) ON DELETE SET NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    -- A short slug, such as `denied` for a command a run was refused.
    kind TEXT NOT NULL,
    minutes FLOAT8,
    tokens INT8,
    detail TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    -- Why it was closed: the owner's or a run's reason, or `expired`.
    closed_reason TEXT,
    CONSTRAINT lessons_status_check CHECK (status IN ('open', 'closed'))
);

-- The open lessons of a kind, newest first, and the expiry's look at a kind's newest lesson.
CREATE INDEX lessons_by_kind ON lessons (kind, status, at);
