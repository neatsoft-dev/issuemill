-- spy4x/ringmaster-next#445: `v_output` took a merged PR as headless only when the session that
-- opened it was an old-engine run, so the new engine's PRs and lines counted as interactive and
-- `v_goal` showed 0 merged PRs since 2026-11-20. A new-engine issue landed on the day its row was
-- last updated, not on the day its PR merged, and `red_main` counted every merge onto a main
-- already red. The column lists stay as they were, so `CREATE OR REPLACE VIEW` keeps every view
-- that reads them (docs/engine-mirror-views.md).

-- Every pull request the new engine names, lower case, with the issue its run or queue item works
-- on (lower case too): a run's `result.prs` (URLs) and `result.merge`, and a queue item's
-- `merges` (`owner/repo#n` entries, turned into the URL GitHub gives `engine_pr_stats`).
CREATE VIEW v_own_prs AS
SELECT DISTINCT lower(issue) AS issue,
  lower(regexp_replace(trim(pr), '^([^/#[:space:]]+/[^/#[:space:]]+)#([0-9]+)$',
    'https://github.com/\1/pull/\2')) AS url
FROM (
  SELECT o.issue, e #>> '{}' AS pr FROM runs o
  CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(o.result->'prs') = 'array'
    THEN o.result->'prs' ELSE '[]' END) e
  WHERE jsonb_typeof(e) = 'string'
  UNION ALL
  SELECT o.issue, m->>'pr' FROM runs o
  CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(o.result->'merge') = 'array'
    THEN o.result->'merge' ELSE '[]' END) m
  UNION ALL
  SELECT q.issue, m->>'pr' FROM queue_items q
  CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(q.merges) = 'array'
    THEN q.merges ELSE '[]' END) m) named
WHERE pr IS NOT NULL;

-- A merged PR is headless when the session that opened it is a run of either engine (a run in
-- both tables once), or when the new engine names it; interactive when only an interactive
-- session opened it. A PR neither opened by a session nor named by the new engine is not counted.
CREATE OR REPLACE VIEW v_output AS
WITH
calls AS (
  SELECT engine_local_day(a.at) AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    a.session_id, a.at, a.message_id, a.cost_micros
  FROM engine_api_calls a
  LEFT JOIN engine_runs r ON r.id::TEXT = split_part(a.session_id, ':', 1)),
spend AS (SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd FROM calls GROUP BY 1, 2),
starts AS (
  SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS start_cost_usd FROM (
    SELECT day, kind, cost_micros,
      ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY at, message_id COLLATE "C") AS n
    FROM calls WHERE strpos(session_id, ':') = 0) first_calls
  WHERE n = 1 GROUP BY 1, 2),
creator AS (
  SELECT url, split_part(session_id, ':', 1) AS root,
    ROW_NUMBER() OVER (PARTITION BY url ORDER BY at, session_id COLLATE "C") AS n
  FROM engine_session_prs),
merged AS (
  SELECT engine_local_day(p.merged_at) AS day,
    CASE WHEN r.id IS NULL AND x.url IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    COUNT(*) AS merged_prs, SUM(p.additions + p.deletions) AS changed_lines
  FROM engine_pr_stats p LEFT JOIN creator c ON c.url = p.url AND c.n = 1
  LEFT JOIN (SELECT id FROM engine_runs UNION SELECT id FROM runs) r ON r.id::TEXT = c.root
  LEFT JOIN (SELECT DISTINCT url FROM v_own_prs) x ON x.url = lower(p.url)
  WHERE p.state = 'MERGED' AND (c.url IS NOT NULL OR x.url IS NOT NULL) GROUP BY 1, 2),
features AS (
  SELECT engine_local_day(q.updated_at) AS day, 'headless' AS kind, COUNT(*) AS features_done
  FROM engine_queue q
  WHERE q.status = 'done'
    AND NOT EXISTS (
      SELECT 1 FROM engine_issue_links l JOIN engine_queue d ON d.issue = l.from_issue
      WHERE l.to_issue = q.issue AND l.kind = 'blocked_by' AND d.status != 'dropped')
  GROUP BY 1),
parts AS (
  SELECT day, 'headless' AS kind, SUM(step::INT4) AS steps_done,
    SUM((held AND NOT step)::INT4) AS dependencies_done
  FROM (
    SELECT engine_local_day(q.updated_at) AS day,
      EXISTS (SELECT 1 FROM engine_issue_links l
        WHERE l.kind = 'step_of' AND q.issue IN (l.from_issue, l.to_issue)) AS step,
      EXISTS (SELECT 1 FROM engine_issue_links l JOIN engine_queue d ON d.issue = l.from_issue
        WHERE l.to_issue = q.issue AND l.kind = 'blocked_by' AND d.status != 'dropped') AS held
    FROM engine_queue q WHERE q.status = 'done') done_items
  GROUP BY 1),
keys AS (
  SELECT day, kind FROM spend UNION SELECT day, kind FROM merged
  UNION SELECT day, kind FROM features UNION SELECT day, kind FROM parts)
SELECT k.day, k.kind, COALESCE(s.cost_usd, 0) AS cost_usd,
  COALESCE(m.merged_prs, 0) AS merged_prs, COALESCE(m.changed_lines, 0) AS changed_lines,
  CASE WHEN m.merged_prs > 0 THEN engine_round(COALESCE(s.cost_usd, 0) / m.merged_prs, 2)
    END AS cost_per_pr,
  CASE WHEN k.kind = 'headless' THEN COALESCE(f.features_done, 0) END AS features_done,
  COALESCE(st.start_cost_usd, 0) AS start_cost_usd,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.steps_done, 0) END AS steps_done,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.dependencies_done, 0) END AS dependencies_done
FROM keys k
LEFT JOIN spend s ON s.day = k.day AND s.kind = k.kind
LEFT JOIN merged m ON m.day = k.day AND m.kind = k.kind
LEFT JOIN features f ON f.day = k.day AND f.kind = k.kind
LEFT JOIN starts st ON st.day = k.day AND st.kind = k.kind
LEFT JOIN parts p ON p.day = k.day AND p.kind = k.kind
WHERE k.day IS NOT NULL
ORDER BY k.day DESC, k.kind;

-- An issue or a run in both engines counts once, as the mirror's. A new-engine issue is merged
-- when a run of its own ended on it (`last_run_status`, NULL on a carried-over row) in a live
-- project and it is done, or dropped as closed with a parked run's merges still on it: the tick
-- merged them and GitHub closed the issue. It lands on the day the last merged PR the new engine
-- names for it merged, or on the day its row was last updated when it names none. A new-engine
-- run costs its `estimate_micros` until its `cost_micros` is known. `red_main` counts red periods
-- per repository: a settled merge (`success`, `failure` or `error` on main) that is red after a
-- green one, or the first settled merge, starts one on its day; any other `main_ci` is skipped.
CREATE OR REPLACE VIEW v_goal AS
WITH
own_done AS (
  SELECT q.issue, COALESCE((
      SELECT max(p.merged_at) FROM v_own_prs x JOIN engine_pr_stats p ON lower(p.url) = x.url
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
    FROM engine_pr_stats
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
