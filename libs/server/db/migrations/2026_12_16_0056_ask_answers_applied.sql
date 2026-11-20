-- spy4x/ringmaster-next#330: the tick applies the owner's Mark done (docs/engine-queue.md, "Marked
-- done"): it queues the blocked item again, or closes the run's action ask and queues its item.
-- NULL until applied; Undo refuses an answer once this is set, because its item has moved on.

ALTER TABLE ask_answers ADD COLUMN applied_at TIMESTAMPTZ(3);
