-- spy4x/ringmaster-next#399: each group's daily limit in whole dollars, set by an administrator on
-- Limits (docs/engine-budget.md, "A group's daily limit"). A group's projects start no new run once
-- the runs of its projects that started today cost its limit; the engine-wide `daily_budget` stays
-- as an upper bound over all groups. A group with no row has a limit of 0, so a group created later
-- runs nothing until its limit is set. A group's hard delete takes its row.
CREATE TABLE group_daily_limits (
    group_id UUID PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    -- Whole dollars; 1000 is the highest daily budget (`MAX_DAILY_BUDGET_USD`).
    usd INT4 NOT NULL CHECK (usd BETWEEN 0 AND 1000),
    -- The person who set it; the migration writes the group's owner.
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- Every group that exists now gets the engine-wide daily budget in force, so tonight runs as
-- before: the one set here (`daily_budget`); else $300 while a project is live; else the mirrored
-- `engine_meta.daily_budget_usd` when it is a whole number from 0 to 1000, else $300. That is
-- `readBudget` in libs/server/engine-overview/read-budget.ts.
INSERT INTO group_daily_limits (group_id, usd, updated_by)
SELECT g.id,
    COALESCE(
        (SELECT usd FROM daily_budget),
        CASE
            WHEN EXISTS (SELECT 1 FROM queue_projects WHERE NOT shadow) THEN 300
            ELSE (
                SELECT CASE
                    WHEN value ~ '^(0|[1-9][0-9]{0,3})$' AND value::int4 <= 1000 THEN value::int4
                END
                FROM engine_meta WHERE key = 'daily_budget_usd'
            )
        END,
        300
    ),
    g.owner_user_id
FROM groups g;
