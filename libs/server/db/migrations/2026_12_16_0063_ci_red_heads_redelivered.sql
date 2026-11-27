-- spy4x/ringmaster-next#295: merge on green asks GitHub to redeliver the lost `pull_request`
-- webhook of a gate-passed head with no checks (docs/engine-queue.md, "A head with no checks").
-- Act 6 records that redelivery, once per head.
ALTER TABLE ci_red_heads DROP CONSTRAINT ci_red_heads_act_check;
ALTER TABLE ci_red_heads ADD CONSTRAINT ci_red_heads_act_check CHECK (act BETWEEN 1 AND 6);
