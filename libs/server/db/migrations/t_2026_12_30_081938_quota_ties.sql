ALTER TABLE engine_quota_history
    ADD COLUMN tie_order INTEGER NOT NULL DEFAULT 0,
    DROP CONSTRAINT engine_quota_history_pkey,
    ADD PRIMARY KEY (provider, subscription, pool, first_at, tie_order);
