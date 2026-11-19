-- spy4x/ringmaster-next#209: how a run ended reaches its queue item: the handoff for the next run,
-- the failed attempts, the merges it asks for and its final status (docs/engine-queue.md, "Claims").

ALTER TABLE queue_items ADD COLUMN handoff TEXT;
ALTER TABLE queue_items ADD COLUMN attempts INT2 NOT NULL DEFAULT 0;
ALTER TABLE queue_items ADD COLUMN merges JSONB;
ALTER TABLE queue_items ADD COLUMN last_run_status INT2;

-- `status`: 1 queued, 2 waiting, 3 dropped, 4 claimed, 5 blocked, 6 done.
ALTER TABLE queue_items DROP CONSTRAINT queue_items_status_check;
ALTER TABLE queue_items ADD CONSTRAINT queue_items_status_check CHECK (status BETWEEN 1 AND 6);
