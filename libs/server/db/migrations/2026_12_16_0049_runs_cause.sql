-- spy4x/ringmaster-next#309: why the starter started a follow-up run (docs/engine-report.md,
-- "Follow-up runs"), the old engine's `engine_runs.cause`. NULL for a fresh lead run and a
-- planning run.
ALTER TABLE runs ADD COLUMN cause TEXT;
ALTER TABLE runs ADD CONSTRAINT runs_cause_check
    CHECK (cause IN ('merge', 'conflict', 'red-ci', 'merge-stopped', 'handoff'));
