-- spy4x/ringmaster-next#296: merge on green hands a gate-passed PR that stays stuck to a lead run
-- (docs/engine-queue.md, "A stuck PR"). Act 7 records when its checks first held the head, act 8
-- its failed merges, and act 9 that lead run, once per head. `count` says how many times a row's
-- act was recorded; a claimed act is recorded once.
ALTER TABLE ci_red_heads ADD COLUMN count INT4 NOT NULL DEFAULT 1;
ALTER TABLE ci_red_heads DROP CONSTRAINT ci_red_heads_act_check;
ALTER TABLE ci_red_heads ADD CONSTRAINT ci_red_heads_act_check CHECK (act BETWEEN 1 AND 9);
