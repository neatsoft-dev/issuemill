-- spy4x/ringmaster#181: the new engine's asks (docs/engine-asks.md), everything that waits on the
-- owner. Shaped like the mirrored `engine_asks`, which the mirror keeps owning until the handover.
--
-- One row per source, kind and question, open or closed, so recording the same ask twice adds
-- nothing. The constraint is not deferrable, because `ON CONFLICT` cannot use a deferrable one.

CREATE TABLE asks (
    id UUID PRIMARY KEY,
    -- The short project name (`projectOf` in libs/domain/engine/project.ts).
    project TEXT NOT NULL,
    -- `owner/repo#n`, or NULL when the ask names no issue.
    issue TEXT,
    -- The run that asked; NULL for an ask from outside a run.
    run_id UUID REFERENCES runs (id) ON DELETE SET NULL,
    -- What added it: `run:<run id>` for an ended run's answer, `ask:<run id>` or `ask:session`
    -- for `engine:ask`.
    source TEXT NOT NULL,
    -- decision, action, injection, outside or info.
    kind TEXT NOT NULL,
    question TEXT NOT NULL,
    -- A decision's options, `[{ "label", "detail" }]`, the recommended one first.
    options JSONB NOT NULL DEFAULT '[]',
    context TEXT NOT NULL DEFAULT '',
    url TEXT,
    created_at TIMESTAMPTZ(3) NOT NULL,
    answer TEXT,
    answered_at TIMESTAMPTZ(3),
    closed_at TIMESTAMPTZ(3),
    commented_at TIMESTAMPTZ(3),
    CONSTRAINT asks_source_kind_question_key UNIQUE (source, kind, question)
);

-- The open asks, oldest first.
CREATE INDEX asks_open ON asks (closed_at, created_at);
