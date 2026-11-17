-- spy4x/ringmaster#393: the tick's gate sweep (docs/engine-queue.md, "One pass"), the old engine's
-- `gate_sweep_at` meta key and `gate_adoptions` table. The sweep reads the owner's open PRs at most
-- every 10 minutes and records a PR head whose reviewer gate passed. Neither name has the
-- `engine_` prefix, so no mirrored table can take it.

-- When the last sweep started. Stored before GitHub is read, so an overlapping tick reads nothing.
CREATE TABLE gate_sweep (
    -- Always TRUE: the table holds one row at most.
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    swept_at TIMESTAMPTZ(3) NOT NULL
);

-- Each PR head the sweep adopted, so it is adopted once. A PR left because a run held its item is
-- not here, so the next sweep tries it again.
CREATE TABLE gate_adoptions (
    -- `spy4x/repo#n`.
    pr TEXT NOT NULL,
    -- The head commit the gate passed on.
    head TEXT NOT NULL,
    adopted_at TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (pr, head)
);
