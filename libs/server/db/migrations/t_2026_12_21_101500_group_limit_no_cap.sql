-- A group's daily limit has no business maximum (was $1000): the INT4 column's range is the only
-- bound. The check is dropped and made again, so a rerun leaves the same table.
ALTER TABLE group_daily_limits DROP CONSTRAINT IF EXISTS group_daily_limits_usd_check;
ALTER TABLE group_daily_limits ADD CONSTRAINT group_daily_limits_usd_check CHECK (usd >= 0);
