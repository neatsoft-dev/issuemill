-- spy4x/ringmaster#174: two more decisions of the shadow tick (docs/engine-queue.md):
-- 6 would_continue (a parked lead run the old engine would continue) and 7 would_plan (a planning
-- run it would start on a focus repository).

ALTER TABLE tick_decisions DROP CONSTRAINT tick_decisions_kind_check;
ALTER TABLE tick_decisions ADD CONSTRAINT tick_decisions_kind_check CHECK (kind BETWEEN 1 AND 7);
