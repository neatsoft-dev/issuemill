-- spy4x/ringmaster-next#223: the Woodpecker pipelines a parked run waits on, which the tick reads
-- until they settle and then clears (docs/engine-queue.md, "Condition wakes"). A JSON list of
-- `{ pipeline, after, pendingSince }`, as the old engine's `queue.watches`; NULL for none.

ALTER TABLE queue_items ADD COLUMN watches JSONB;
