-- Store weekly PR check-time metrics and 4-week baseline comparisons per enabled project.
ALTER TABLE weekly_messages
    ADD COLUMN check_times JSONB NOT NULL DEFAULT '[]'::jsonb;
