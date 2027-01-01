-- One CPU limit holds new work (docs/engine-queue.md, "Set the CPU limit"): the CI queue limit, the
-- lower limits for other projects, the finishing cap, the slot kept for a red `main`, "Focus
-- today", strict mode and the idle hold are gone, with what they stored.
DROP INDEX IF EXISTS runs_one_red_fix;
ALTER TABLE runs DROP COLUMN IF EXISTS red_fix;
ALTER TABLE engine_load_limits
    DROP COLUMN IF EXISTS ci,
    DROP COLUMN IF EXISTS pressure_other,
    DROP COLUMN IF EXISTS ci_other,
    DROP COLUMN IF EXISTS finish_cap;
ALTER TABLE project_priorities DROP COLUMN IF EXISTS focus_until;
ALTER TABLE engine_priority_policy DROP COLUMN IF EXISTS mode;
DROP TABLE IF EXISTS project_idle_holds;
