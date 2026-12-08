-- spy4x/issuemill#374: the idle hold's streak (`idle-hold.ts`) and the pass's ended runs
-- (`own-settings.ts`) filter runs by the project of their issue on every tick. The expression is
-- the queries' own, byte for byte, so the planner matches it; `started_at DESC` serves the streak's
-- newest-first order.
CREATE INDEX runs_by_project
    ON runs (split_part(split_part(issue, '#', 1), '/', 2), started_at DESC)
    WHERE issue IS NOT NULL;
