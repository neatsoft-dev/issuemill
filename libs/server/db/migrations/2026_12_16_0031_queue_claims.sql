-- spy4x/ringmaster-next#201: the dispatcher claims a queue item before it starts the item's lead
-- run, so one issue gets one lead, also across a crash (docs/engine-queue.md, "Claims").

ALTER TABLE queue_items ADD COLUMN run_id UUID;
ALTER TABLE queue_items ADD COLUMN lease_until TIMESTAMPTZ(3);

-- `status`: 1 queued, 2 waiting, 3 dropped, 4 claimed.
ALTER TABLE queue_items DROP CONSTRAINT queue_items_status_check;
ALTER TABLE queue_items ADD CONSTRAINT queue_items_status_check CHECK (status BETWEEN 1 AND 4);
ALTER TABLE queue_items ADD CONSTRAINT queue_items_claim_check
    CHECK (status <> 4 OR (run_id IS NOT NULL AND lease_until IS NOT NULL));
