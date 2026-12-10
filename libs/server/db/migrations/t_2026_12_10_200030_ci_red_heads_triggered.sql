-- spy4x/issuemill#1184: merge on green triggers a pipeline itself on a gate-passed head that has
-- had no checks for 30 minutes, by editing the PR's body (docs/engine-queue.md, "A head with no
-- checks"). Act 10 records that trigger, once per head.
ALTER TABLE ci_red_heads DROP CONSTRAINT ci_red_heads_act_check;
ALTER TABLE ci_red_heads ADD CONSTRAINT ci_red_heads_act_check CHECK (act BETWEEN 1 AND 10);
