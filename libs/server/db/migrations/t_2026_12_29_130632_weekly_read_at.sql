-- Existing read_at values may come from session-only reports.
ALTER TABLE engine_usage ADD COLUMN IF NOT EXISTS weekly_read_at TIMESTAMPTZ(3);
