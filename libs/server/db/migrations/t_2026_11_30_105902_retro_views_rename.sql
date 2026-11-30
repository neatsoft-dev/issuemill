-- spy4x/ringmaster#533: on 2026-11-28 `spy4x/ringmaster` became `spy4x/ringmaster-prototype` and
-- `spy4x/ringmaster-next` became `spy4x/ringmaster`. `engine_pr_stats` keeps every row under the
-- name it was checked under, so the retro views saw two repositories for one, restarted red periods
-- at the rename, and took the prototype's PRs for this repository's. The column lists stay as they
-- were, so `CREATE OR REPLACE VIEW` keeps every view that reads them (docs/engine-mirror-views.md).

-- `engine_pr_stats` under today's repository names, one row per repository and PR number, its URL
-- rebuilt from both, the latest check kept when one PR has rows under both names. A
-- `spy4x/ringmaster` row checked before the cutover is the prototype's: the last one was checked on
-- 2026-11-19 09:40 UTC and the first of the renamed repository on 2026-11-28 18:40 UTC. A
-- `spy4x/ringmaster-next` row is always the renamed repository's, even checked after the cutover.
CREATE VIEW v_pr_stats AS
SELECT DISTINCT ON (repo, number) 'https://github.com/' || repo || '/pull/' || number AS url,
  repo, number, state, merged_at, additions, deletions, checked_at, title, merge_commit, main_ci
FROM (
  SELECT CASE
      WHEN repo = 'spy4x/ringmaster-next' THEN 'spy4x/ringmaster'
      WHEN repo = 'spy4x/ringmaster' AND checked_at < '2026-11-28T00:00:00Z'
        THEN 'spy4x/ringmaster-prototype'
      ELSE repo END AS repo,
    number, state, merged_at, additions, deletions, checked_at, title, merge_commit, main_ci
  FROM engine_pr_stats) named
ORDER BY repo, number, checked_at DESC, merged_at DESC NULLS LAST;

CREATE OR REPLACE VIEW v_red_main AS
SELECT engine_local_day(merged_at) AS day, repo, COUNT(*) AS red_merges,
  string_agg(url, ',' ORDER BY merged_at, url COLLATE "C") AS prs
FROM v_pr_stats
WHERE state = 'MERGED' AND main_ci IN ('failure', 'error') AND merged_at IS NOT NULL
GROUP BY 1, 2
ORDER BY day DESC, repo;

-- An issue or a run in both engines counts once, as the mirror's. A new-engine issue is merged
-- when a run of its own ended on it (`last_run_status`, NULL on a carried-over row) in a live
-- project and it is done, or dropped as closed with a parked run's merges still on it: the tick
-- merged them and GitHub closed the issue. It lands on the day the last merged PR the new engine
-- names for it merged, or on the day its row was last updated when it names none. A PR it names
-- matches `v_pr_stats` by repository and number, `spy4x/ringmaster-next` read as
-- `spy4x/ringmaster`. A new-engine run costs its `estimate_micros` until its `cost_micros` is
-- known. `red_main` counts red periods per repository of `v_pr_stats`: a settled merge
-- (`success`, `failure` or `error` on main) that is red after a green one, or the first settled
-- merge, starts one on its day; any other `main_ci` is skipped.
CREATE OR REPLACE VIEW v_goal AS
WITH
own_done AS (
  SELECT q.issue, COALESCE((
      SELECT max(p.merged_at) FROM v_own_prs x JOIN v_pr_stats p
        ON lower(p.url) = regexp_replace(x.url,
          '^https://github\.com/spy4x/ringmaster-next/pull/([0-9]+)$',
          'https://github.com/spy4x/ringmaster/pull/\1')
      WHERE x.issue = lower(q.issue) AND p.state = 'MERGED'), q.updated_at) AS at
  FROM queue_items q
  WHERE q.last_run_status IS NOT NULL
    AND q.project IN (SELECT project FROM queue_projects WHERE NOT shadow)
    AND (q.status = 6 OR (q.status = 3 AND q.reason = 'closed' AND q.merges IS NOT NULL))),
done AS (
  SELECT engine_local_day(at) AS day, COUNT(*) AS merged_issues FROM (
    SELECT q.updated_at AS at FROM engine_queue q WHERE q.status = 'done'
      AND NOT EXISTS (SELECT 1 FROM own_done o WHERE lower(o.issue) = lower(q.issue))
    UNION ALL
    SELECT at FROM own_done) d
  GROUP BY 1),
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
