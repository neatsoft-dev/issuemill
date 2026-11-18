-- spy4x/ringmaster#446: one row per tick pass the load hold held (docs/engine-queue.md, "One pass"),
-- the shadow tick's own record. `engine_load_holds` stays the mirror's copy of the old engine's.
CREATE TABLE tick_load_holds (
    tick_id UUID PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    -- `cpu-pressure` or `ci-pending`.
    signal TEXT NOT NULL,
    value FLOAT8 NOT NULL,
    lim FLOAT8 NOT NULL,
    -- The finishing runs the pass let through, a JSON array of `continue <run id>` or issue refs;
    -- NULL for none.
    let_through JSONB
);
