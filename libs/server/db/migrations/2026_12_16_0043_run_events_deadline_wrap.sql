-- spy4x/ringmaster-next#261: a run event of kind 11, the request to wrap up 15 minutes before the
-- run's deadline. The run's supervisor records it (docs/engine-runs.md).
ALTER TABLE run_events DROP CONSTRAINT run_events_kind_check;
ALTER TABLE run_events ADD CONSTRAINT run_events_kind_check CHECK (kind BETWEEN 1 AND 11);
