-- A lead run that finishes work: it continues a parked run, or works a queue item that continues
-- from a handoff or finishes a merge (libs/server/engine-queue/starter.ts). The load hold counts
-- the running ones against its cap, as the old engine's `finishing` event.
ALTER TABLE runs ADD COLUMN finishing BOOLEAN NOT NULL DEFAULT false;

-- The new engine's idle hold on a project (libs/server/engine-queue/idle-hold.ts): no new lead
-- run of it starts before `until`. The row stays after the hold ends: the next idle streak counts
-- only runs started after it. Resuming the engine sets every later `until` to the resume time.
CREATE TABLE project_idle_holds (
    -- The repository's name, as `queue_items.project`.
    project TEXT PRIMARY KEY,
    until TIMESTAMPTZ(3) NOT NULL
);
