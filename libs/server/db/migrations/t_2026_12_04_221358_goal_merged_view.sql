-- spy4x/ringmaster#875: the overview's key figures summed `merged_issues` from `v_goal`, which made
-- Postgres compute the whole view, and `v_goal` found each queue item's merged PRs in a subquery
-- per item over `v_own_prs` and `v_pr_stats`: 11.8 seconds on this instance's rows. `v_goal_merged`
-- holds the same per-day count, its own PRs joined once, and `v_goal` reads it. Every column,
-- type and row of `v_goal` stays as it was (docs/engine-mirror-views.md).

-- An issue or a run in both engines counts once, as the mirror's. A new-engine issue is merged
-- when a run of its own ended on it (`last_run_status`, NULL on a carried-over row) in a live
-- project and it is done, or dropped as closed with a parked run's merges still on it: the tick
-- merged them and GitHub closed the issue. It lands on the day the last merged PR the new engine
-- names for it merged, or on the day its row was last updated when it names none. A PR it names
-- matches `v_pr_stats` by repository and number, `spy4x/ringmaster-next` read as
-- `spy4x/ringmaster`.
CREATE VIEW v_goal_merged AS
WITH
own AS (
  SELECT x.issue, max(p.merged_at) AS merged_at
  FROM v_own_prs x JOIN v_pr_stats p
    ON lower(p.url) = regexp_replace(x.url,
      '^https://github\.com/spy4x/ringmaster-next/pull/([0-9]+)$',
      'https://github.com/spy4x/ringmaster/pull/\1')
  WHERE p.state = 'MERGED'
  GROUP BY 1),
own_done AS MATERIALIZED (
  SELECT q.issue, COALESCE(own.merged_at, q.updated_at) AS at
  FROM queue_items q LEFT JOIN own ON own.issue = lower(q.issue)
  WHERE q.last_run_status IS NOT NULL
    AND q.project IN (SELECT project FROM queue_projects WHERE NOT shadow)
    AND (q.status = 6 OR (q.status = 3 AND q.reason = 'closed' AND q.merges IS NOT NULL)))
SELECT engine_local_day(at) AS day, COUNT(*) AS merged_issues FROM (
  SELECT q.updated_at AS at FROM engine_queue q WHERE q.status = 'done'
    AND NOT EXISTS (SELECT 1 FROM own_done o WHERE lower(o.issue) = lower(q.issue))
  UNION ALL
  SELECT at FROM own_done) d
GROUP BY 1;

-- `merged_issues` comes from `v_goal_merged`. A new-engine run costs its `estimate_micros` until
-- its `cost_micros` is known. `red_main` counts red periods per repository of `v_pr_stats`: a
-- settled merge (`success`, `failure` or `error` on main) that is red after a green one, or the
-- first settled merge, starts one on its day; any other `main_ci` is skipped.
CREATE OR REPLACE VIEW v_goal AS
WITH
done AS (SELECT day, merged_issues FROM v_goal_merged),
own_runs AS (
  SELECT o.* FROM runs o WHERE NOT EXISTS (SELECT 1 FROM engine_runs r WHERE r.id = o.id)),
spend AS (
  SELECT engine_local_day(started_at) AS day, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd FROM (
    SELECT started_at, cost_micros FROM engine_runs
    UNION ALL
    SELECT started_at, COALESCE(cost_micros, estimate_micros) FROM own_runs) u
  GROUP BY 1),
rounds AS (
  SELECT engine_local_day(started_at) AS day, SUM(review_rounds) AS rounds, SUM(prs) AS prs
  FROM v_sessions WHERE kind = 'headless' GROUP BY 1),
reverts AS (
  SELECT engine_local_day(merged_at) AS day, COUNT(*) AS reverts
  FROM engine_pr_stats WHERE state = 'MERGED' AND title ILIKE 'revert%' GROUP BY 1),
red AS (
  SELECT engine_local_day(merged_at) AS day, COUNT(*)::NUMERIC AS red_main FROM (
    SELECT merged_at, main_ci,
      LAG(main_ci) OVER (PARTITION BY repo ORDER BY merged_at, url COLLATE "C") AS before
    FROM v_pr_stats
    WHERE state = 'MERGED' AND merged_at IS NOT NULL
      AND main_ci IN ('success', 'failure', 'error')) settled
  WHERE main_ci IN ('failure', 'error') AND (before IS NULL OR before = 'success')
  GROUP BY 1),
lead_runs AS (
  SELECT engine_local_day(started_at) AS day,
    CASE WHEN status = 'parked' AND CASE WHEN jsonb_typeof(result->'merge') = 'array'
        THEN jsonb_array_length(result->'merge') ELSE 0 END > 0
      THEN 'handed' ELSE status END AS outcome
  FROM (
    SELECT started_at, status, result FROM engine_runs WHERE parent IS NULL AND mode = 3
    UNION ALL
    -- `runs.status` by its code, as `STATUS_NAMES` in libs/server/engine-runs/run.ts names it.
    SELECT started_at, (ARRAY['running', 'done', 'parked', 'blocked', 'waiting', 'failed',
      'timeout', 'budget', 'turns', 'stopped'])[status], result
    FROM own_runs WHERE mode = 3) u),
outcomes AS (
  SELECT day, COUNT(*) FILTER (WHERE outcome = 'done') AS runs_done,
    COUNT(*) FILTER (WHERE outcome = 'handed') AS runs_handed,
    COUNT(*) FILTER (WHERE outcome = 'parked') AS runs_parked,
    COUNT(*) FILTER (WHERE outcome = 'waiting') AS runs_waiting,
    COUNT(*) FILTER (WHERE outcome = 'blocked') AS runs_blocked
  FROM lead_runs GROUP BY 1),
days AS (
  SELECT day FROM done UNION SELECT day FROM spend UNION SELECT day FROM rounds
  UNION SELECT day FROM reverts UNION SELECT day FROM red
  UNION SELECT day FROM outcomes
  UNION SELECT day FROM v_output WHERE kind = 'headless')
SELECT days.day, COALESCE(done.merged_issues, 0) AS merged_issues,
  COALESCE(spend.cost_usd, 0) AS cost_usd,
  CASE WHEN spend.cost_usd > 0
    THEN engine_round(COALESCE(done.merged_issues, 0) / spend.cost_usd, 4)
    END AS issues_per_dollar,
  COALESCE(reverts.reverts, 0) AS reverts,
  CASE WHEN rounds.prs > 0 THEN engine_round(rounds.rounds::FLOAT8 / rounds.prs::FLOAT8, 2)
    END AS reviewer_rounds_per_pr,
  COALESCE(o.merged_prs, 0) AS merged_prs, COALESCE(o.changed_lines, 0) AS changed_lines,
  CASE WHEN o.merged_prs > 0 THEN engine_round(COALESCE(spend.cost_usd, 0) / o.merged_prs, 2)
    END AS cost_per_pr,
  COALESCE(o.features_done, 0) AS features_done, COALESCE(o.start_cost_usd, 0) AS start_cost_usd,
  COALESCE(red.red_main, 0) AS red_main,
  COALESCE(outcomes.runs_done, 0) AS runs_done, COALESCE(outcomes.runs_handed, 0) AS runs_handed,
  COALESCE(outcomes.runs_parked, 0) AS runs_parked,
  COALESCE(outcomes.runs_waiting, 0) AS runs_waiting,
  COALESCE(outcomes.runs_blocked, 0) AS runs_blocked
FROM days
LEFT JOIN done ON done.day = days.day
LEFT JOIN spend ON spend.day = days.day
LEFT JOIN rounds ON rounds.day = days.day
LEFT JOIN reverts ON reverts.day = days.day
LEFT JOIN red ON red.day = days.day
LEFT JOIN outcomes ON outcomes.day = days.day
LEFT JOIN v_output o ON o.day = days.day AND o.kind = 'headless'
WHERE days.day IS NOT NULL
ORDER BY days.day DESC;
