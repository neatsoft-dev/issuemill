-- spy4x/ringmaster-next#279: run events of kinds 12 and 13, a message the owner sent a running run
-- from the API and its delivery to the run's message file by the supervisor (docs/engine-runs.md).
ALTER TABLE run_events DROP CONSTRAINT run_events_kind_check;
ALTER TABLE run_events ADD CONSTRAINT run_events_kind_check CHECK (kind BETWEEN 1 AND 13);
