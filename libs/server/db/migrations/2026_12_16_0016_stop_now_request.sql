-- spy4x/ringmaster#197: a run event of kind 8, a "stop now" asked from the API. The run's
-- supervisor on the host sees it within seconds and stops the run (docs/engine-runs.md).
ALTER TABLE run_events DROP CONSTRAINT run_events_kind_check;
ALTER TABLE run_events ADD CONSTRAINT run_events_kind_check CHECK (kind BETWEEN 1 AND 8);
