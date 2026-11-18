-- spy4x/ringmaster#454: a run event of kind 9, the advice to a long lead run to hand off. The
-- run's supervisor records it 90 minutes after the launch (docs/engine-runs.md).
ALTER TABLE run_events DROP CONSTRAINT run_events_kind_check;
ALTER TABLE run_events ADD CONSTRAINT run_events_kind_check CHECK (kind BETWEEN 1 AND 9);
