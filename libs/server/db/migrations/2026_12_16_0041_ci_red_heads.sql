-- spy4x/ringmaster-next#197: what merge on green did about a gate-passed PR whose pipeline went red
-- (docs/engine-queue.md, "A red pipeline"), the old engine's `restarted` on a merge entry. One row
-- per act and head, so a pipeline is restarted once per head, and a lead run starts once per head
-- and once more after a failed one.

CREATE TABLE ci_red_heads (
    -- `spy4x/repo#n`.
    pr TEXT NOT NULL,
    -- The head commit whose pipeline went red.
    head TEXT NOT NULL,
    -- 1 restarted its pipelines, 2 started a lead run on its item, 3 Woodpecker refused the
    -- restart, 4 a failed lead run gave the head back for its one retake.
    act INT2 NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (pr, head, act),
    CONSTRAINT ci_red_heads_act_check CHECK (act BETWEEN 1 AND 4)
);
