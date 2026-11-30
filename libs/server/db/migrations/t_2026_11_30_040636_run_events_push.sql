-- spy4x/ringmaster#547: run events of kinds 14 and 15, a push a run asked for with
-- `engine:agent-run push` and its sending by the run's supervisor (docs/engine-runs.md).
ALTER TABLE run_events DROP CONSTRAINT run_events_kind_check;
ALTER TABLE run_events ADD CONSTRAINT run_events_kind_check CHECK (kind BETWEEN 1 AND 15);
