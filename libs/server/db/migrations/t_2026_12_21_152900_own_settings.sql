-- A NULL actor identifies an import. Never overwrite an operator's settings on replay.
ALTER TABLE engine_ceiling ALTER COLUMN updated_by DROP NOT NULL;
ALTER TABLE engine_load_limits ALTER COLUMN updated_by DROP NOT NULL;
ALTER TABLE project_priorities ALTER COLUMN updated_by DROP NOT NULL;

INSERT INTO engine_ceiling (max_leads)
SELECT value::int FROM engine_meta
WHERE key = 'max_leads' AND value ~ '^[1-9][0-9]{0,8}$'
  AND NOT EXISTS (SELECT FROM engine_ceiling)
ON CONFLICT DO NOTHING;

-- Match loadLimitsOf: a missing lower limit is half the effective upper, rounded up.
WITH limits AS (
    SELECT
        coalesce(max(value::int) FILTER (WHERE key = 'cpu_pressure_percent'
            AND value ~ '^(0|[1-9][0-9]?|100)$'), 40) AS pressure,
        coalesce(max(value::int) FILTER (WHERE key = 'ci_pending_limit'
            AND value ~ '^(0|[1-9][0-9]?)$'), 4) AS ci,
        max(value::int) FILTER (WHERE key = 'cpu_pressure_other_percent'
            AND value ~ '^(0|[1-9][0-9]?|100)$') AS pressure_other,
        max(value::int) FILTER (WHERE key = 'ci_pending_other_limit'
            AND value ~ '^(0|[1-9][0-9]?)$') AS ci_other,
        coalesce(max(value::int) FILTER (WHERE key = 'load_finish_cap'
            AND value ~ '^(0|[1-9][0-9]*)$'), 2) AS finish_cap
    FROM engine_meta
    WHERE key IN ('cpu_pressure_percent', 'ci_pending_limit', 'cpu_pressure_other_percent',
                  'ci_pending_other_limit', 'load_finish_cap')
      AND NOT EXISTS (SELECT FROM engine_load_limits)
    HAVING count(*) > 0
)
INSERT INTO engine_load_limits (pressure, ci, pressure_other, ci_other, finish_cap)
SELECT pressure, ci, coalesce(pressure_other, (pressure + 1) / 2),
       coalesce(ci_other, (ci + 1) / 2), finish_cap FROM limits
ON CONFLICT DO NOTHING;

-- Until the first policy edit the registry determines order, including projects without weights.
INSERT INTO project_priorities (project, position, weight, focus_until, updated_at)
SELECT project, 0, weight, focus_until::timestamptz, updated_at FROM engine_project_priorities
WHERE NOT EXISTS (SELECT FROM engine_priority_policy)
ON CONFLICT DO NOTHING;

-- Orders can exist without inputs. Keep both independently and validate them as before.
CREATE TABLE IF NOT EXISTS initial_planning (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
INSERT INTO initial_planning (key, value)
SELECT key, value FROM engine_meta
WHERE starts_with(key, 'planner_order:') OR starts_with(key, 'planner_input:')
ON CONFLICT DO NOTHING;
