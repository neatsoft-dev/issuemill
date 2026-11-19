-- spy4x/ringmaster-next#206: when the tick carried a live project's old queue holds (`waiting`,
-- `blocked` and `done` rows of `engine_queue`) into `queue_items`, once
-- (libs/server/engine-queue/carry-over.ts). NULL until then; the old holds stop applying to it.
ALTER TABLE queue_projects ADD COLUMN holds_carried_at TIMESTAMPTZ(3);
