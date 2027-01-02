-- Per-hour observation preservation (neatsoft-dev/issuemill#35): holds the last accepted
-- observation time of each completed earlier 15-minute UTC bucket in the stretch. NULL on
-- older pre-migration rows where interior times were not recorded.
ALTER TABLE engine_quota_history ADD COLUMN quarter_ends TIMESTAMPTZ(3)[];
