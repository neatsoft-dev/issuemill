-- spy4x/issuemill#1727: the owner's Mark done of a blocked item keeps the reason he saw, so the
-- answer still finds its item after a later write moves the item's `updated_at` or the carry-over
-- prefixes its reason (docs/engine-queue.md, "Marked done").
ALTER TABLE ask_answers
    -- The raw `reason` of the blocked item the owner saw, not the screen's fallback text; NULL for
    -- an ask's answer and for an item that had no reason.
    ADD COLUMN blocked_reason TEXT;

-- Each blocked-item answer takes the reason of the item it was keyed to: this instance's queue
-- item first, else the old engine's mirrored row.
UPDATE ask_answers ans
SET blocked_reason = (
    SELECT found.reason FROM (
        SELECT q.reason, 1 AS source FROM queue_items q
            WHERE q.issue = ans.issue AND q.updated_at = ans.blocked_since
        UNION ALL
        SELECT e.reason, 2 FROM engine_queue e
            WHERE e.issue = ans.issue AND e.updated_at = ans.blocked_since
    ) found ORDER BY found.source LIMIT 1
)
WHERE ans.ask_id IS NULL;
