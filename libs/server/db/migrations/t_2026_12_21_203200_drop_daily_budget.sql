-- Each group's `group_daily_limits` replaced the engine-wide daily budget, and no code reads the
-- old table.
DROP TABLE IF EXISTS daily_budget;
