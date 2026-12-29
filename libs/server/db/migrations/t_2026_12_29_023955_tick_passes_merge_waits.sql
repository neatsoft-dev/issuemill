-- The dispatcher fills this after the tick commits, only for repositories with a wait.
ALTER TABLE tick_passes ADD COLUMN IF NOT EXISTS merge_waits JSONB;
