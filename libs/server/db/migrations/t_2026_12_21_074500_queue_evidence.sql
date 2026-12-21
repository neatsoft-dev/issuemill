-- spy4x/issuemill#1726: a run's record that a blocked item's prerequisite or action is done
-- (docs/engine-queue.md, "Recorded evidence"). The tick queues the item again, so the owner is not
-- asked for work a later run finished. No foreign key to the run or the item, like every engine
-- table: the item's row is rewritten by the tick.

CREATE TABLE queue_evidence (
    -- UUID version 7, made by the application.
    id UUID PRIMARY KEY,
    -- The blocked item, spelled as its `queue_items.issue` is.
    issue TEXT NOT NULL,
    -- The run that recorded it.
    run_id UUID NOT NULL,
    -- The item's `reason` when recorded, so a later block with another reason is not released by
    -- it; NULL when the item had none. The item's `updated_at` is no key: the tick moves it.
    reason TEXT,
    -- What the run saw: at most 2000 characters.
    evidence TEXT NOT NULL,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    -- When the tick queued the item again; NULL while it waits.
    applied_at TIMESTAMPTZ(3),
    CONSTRAINT queue_evidence_evidence_check CHECK (char_length(evidence) BETWEEN 1 AND 2000)
);

-- One live row per block, so recording twice before the tick adds nothing.
CREATE UNIQUE INDEX queue_evidence_live ON queue_evidence (lower(issue), COALESCE(reason, ''))
    WHERE applied_at IS NULL;
