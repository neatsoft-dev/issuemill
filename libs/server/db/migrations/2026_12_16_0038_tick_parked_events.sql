-- spy4x/ringmaster-next#206: what the new engine did with a parked lead run of the old engine on a
-- live project (docs/engine-queue.md, "Parked runs on a live project"). Not `engine_events`: the
-- mirror deletes every row the old engine's file lacks.
CREATE TABLE tick_parked_events (
    id UUID PRIMARY KEY,
    -- The parked run in `engine_runs`. No foreign key: the mirror rewrites that table.
    parked_id UUID NOT NULL,
    -- 1 continued (`detail` is the new run's id), 2 refused (`detail` is why), 3 issue closed
    -- (`detail` is the issue).
    kind INT2 NOT NULL,
    detail TEXT NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT tick_parked_events_kind_check CHECK (kind BETWEEN 1 AND 3)
);

-- A parked run is continued or ended once at most.
CREATE UNIQUE INDEX tick_parked_events_one_end ON tick_parked_events (parked_id)
    WHERE kind IN (1, 3);

-- 15 continue: the engine continues a parked lead run of a live project.
ALTER TABLE tick_decisions DROP CONSTRAINT tick_decisions_kind_check;
ALTER TABLE tick_decisions ADD CONSTRAINT tick_decisions_kind_check CHECK (kind BETWEEN 1 AND 15);
