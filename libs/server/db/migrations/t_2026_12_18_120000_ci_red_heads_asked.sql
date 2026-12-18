-- spy4x/issuemill#1470: a red head still red after its second lead run ended gets one ask to the
-- owner (docs/engine-queue.md, "A red pipeline"). Act 12 records that ask.
ALTER TABLE ci_red_heads DROP CONSTRAINT ci_red_heads_act_check;
ALTER TABLE ci_red_heads ADD CONSTRAINT ci_red_heads_act_check CHECK (act BETWEEN 1 AND 12);
