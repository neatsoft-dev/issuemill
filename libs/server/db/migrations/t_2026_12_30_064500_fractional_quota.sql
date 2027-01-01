ALTER TABLE engine_quota_history
    DROP CONSTRAINT engine_quota_history_percent_check,
    ALTER COLUMN percent TYPE FLOAT8,
    ADD CHECK (percent >= 0 AND percent < 'Infinity'::FLOAT8);
