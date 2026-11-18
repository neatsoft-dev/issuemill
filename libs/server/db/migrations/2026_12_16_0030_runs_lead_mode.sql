-- spy4x/ringmaster-next#196: the dispatcher records its runs as lead runs, the only mode that gets
-- the handoff nudge (docs/engine-runs.md, "What it does").

ALTER TABLE runs DROP CONSTRAINT runs_mode_check;
ALTER TABLE runs ADD CONSTRAINT runs_mode_check CHECK (mode IN (1, 2, 3));
