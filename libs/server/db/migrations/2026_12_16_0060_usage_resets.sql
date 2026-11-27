-- spy4x/ringmaster-next#368: each account's usage comes from its runs' `rate_limit_event`, which
-- also tells when each window resets (docs/engine-queue.md, "Accounts"). NULL is not known: a
-- reading from `claude -p /usage`, or one whose event left that window out.
ALTER TABLE engine_usage ADD COLUMN session_resets_at TIMESTAMPTZ(3);
ALTER TABLE engine_usage ADD COLUMN weekly_resets_at TIMESTAMPTZ(3);
