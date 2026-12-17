-- spy4x/issuemill#1375: merge on green merges main into a PR red only in files it does not change,
-- once per PR (docs/engine-queue.md, "A conflicting PR"). Act 11 records that merge under the head
-- `''`.
ALTER TABLE ci_red_heads DROP CONSTRAINT ci_red_heads_act_check;
ALTER TABLE ci_red_heads ADD CONSTRAINT ci_red_heads_act_check CHECK (act BETWEEN 1 AND 11);
