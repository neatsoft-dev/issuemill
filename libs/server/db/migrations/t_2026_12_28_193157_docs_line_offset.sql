-- Lines checked at the millisecond immediately after merged_until, in pull request number order.
ALTER TABLE docs_runs ADD COLUMN line_offset INT4 NOT NULL DEFAULT 0 CHECK (line_offset >= 0);
