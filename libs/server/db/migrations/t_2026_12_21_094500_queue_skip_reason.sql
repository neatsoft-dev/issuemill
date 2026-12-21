-- spy4x/issuemill#1501: why the tick's last pass skipped a queued item. A live project's skip is
-- no `tick_decisions` row (docs/engine-queue.md, "What a pass writes"), so the item keeps it.
ALTER TABLE queue_items
    -- The reason of the item's `skipped` decision in the last pass, or of that pass's stop when it
    -- ended before reaching the item. NULL when the pass did not skip it.
    ADD COLUMN IF NOT EXISTS skip_reason TEXT;
