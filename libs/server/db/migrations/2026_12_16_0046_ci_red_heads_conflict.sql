-- spy4x/ringmaster-next#262: merge on green merges main into a conflicting gate-passed PR in code,
-- and starts a lead run when it cannot (docs/engine-queue.md, "A conflicting PR"). Act 5 records
-- that lead run, once per head.
ALTER TABLE ci_red_heads DROP CONSTRAINT ci_red_heads_act_check;
ALTER TABLE ci_red_heads ADD CONSTRAINT ci_red_heads_act_check CHECK (act BETWEEN 1 AND 5);
