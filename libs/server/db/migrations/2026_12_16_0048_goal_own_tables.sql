-- spy4x/ringmaster-next#265: since the switch to the new engine, its runs and queue items live in
-- `runs` and `queue_items`, while `v_session_kind` and `v_goal` read only the mirror's frozen
-- `engine_*` tables, so every goal metric went flat. Both views now read both engines and count a
-- run or an issue in both once. The column lists stay as they were, so `CREATE OR REPLACE VIEW`
-- keeps every view that reads them (`v_sessions`, `v_output`, `v_daily_spend` and the rest).

-- A session is a headless run of either engine: the mirror's `engine_runs` or the new engine's
-- `runs`, which has no parent column.
CREATE OR REPLACE VIEW v_session_kind AS
SELECT s.id, COALESCE(s.parent_id, r.parent::TEXT) AS parent_id, COALESCE(o.id, r.id) AS run_id,
  CASE WHEN s.is_subagent THEN 'subagent' WHEN COALESCE(o.id, r.id) IS NOT NULL THEN 'headless'
    ELSE 'interactive' END AS kind
FROM engine_sessions s LEFT JOIN engine_runs r ON r.id::TEXT = s.id
LEFT JOIN runs o ON o.id::TEXT = s.id;

-- An issue or a run in both engines counts once, as the mirror's. A new-engine issue is merged
-- when a run of its own ended on it (`last_run_status`, NULL on a carried-over row) in a live
-- project and it is done, or dropped as closed with a parked run's merges still on it: the tick
-- merged them and GitHub closed the issue. A new-engine run costs its `estimate_micros` until its
-- `cost_micros` is known.
CREATE OR REPLACE VIEW v_goal AS
WITH
own_done AS (
  SELECT issue, updated_at FROM queue_items
  WHERE last_run_status IS NOT NULL
    AND project IN (SELECT project FROM queue_projects WHERE NOT shadow)
    AND (status = 6 OR (status = 3 AND reason = 'closed' AND merges IS NOT NULL))),
done AS (
  SELECT engine_local_day(updated_at) AS day, COUNT(*) AS merged_issues FROM (
    SELECT q.updated_at FROM engine_queue q WHERE q.status = 'done'
      AND NOT EXISTS (SELECT 1 FROM own_done o WHERE lower(o.issue) = lower(q.issue))
    UNION ALL
    SELECT updated_at FROM own_done) d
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
red AS (SELECT day, SUM(red_merges) AS red_main FROM v_red_main GROUP BY 1),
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
