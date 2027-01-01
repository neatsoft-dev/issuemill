-- The engine prices Codex and Antigravity runs from token use. Ignore calls under those runs,
-- so each run contributes once and only call-level providers contribute to start costs.
CREATE OR REPLACE VIEW v_output AS
WITH
either_runs AS (SELECT id::TEXT AS id FROM engine_runs UNION SELECT id::TEXT FROM runs),
run_costs AS (
  SELECT id::TEXT AS id, engine_local_day(started_at) AS day,
    COALESCE(cost_micros, estimate_micros) AS cost_micros
  FROM runs WHERE provider IN (2, 3)),
calls AS (
  SELECT engine_local_day(a.at) AS day,
    CASE WHEN r.id IS NULL THEN 'interactive' ELSE 'headless' END AS kind,
    a.session_id, a.at, a.message_id, a.cost_micros
  FROM engine_api_calls a
  LEFT JOIN either_runs r ON r.id = split_part(a.session_id, ':', 1)
  WHERE NOT EXISTS (SELECT 1 FROM run_costs c WHERE c.id = r.id)),
spend AS (
  SELECT day, kind, SUM(cost_micros)::FLOAT8 / 1e6 AS cost_usd FROM (
    SELECT day, kind, cost_micros FROM calls
    UNION ALL
    SELECT day, 'headless', cost_micros FROM run_costs) costs
  GROUP BY 1, 2),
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
prs AS (
  SELECT min(p.merged_at) AS merged_at, max(p.additions + p.deletions) AS changed_lines,
    bool_or(r.id IS NOT NULL OR x.url IS NOT NULL) AS headless
  FROM engine_pr_stats p LEFT JOIN creator c ON c.url = p.url AND c.n = 1
  LEFT JOIN either_runs r ON r.id = c.root
  LEFT JOIN (SELECT DISTINCT url FROM v_own_prs) x ON x.url = lower(p.url)
  WHERE p.state = 'MERGED' AND (c.url IS NOT NULL OR x.url IS NOT NULL)
  GROUP BY COALESCE(p.merge_commit, lower(p.repo)), p.number),
merged AS (
  SELECT engine_local_day(merged_at) AS day,
    CASE WHEN headless THEN 'headless' ELSE 'interactive' END AS kind,
    COUNT(*) AS merged_prs, SUM(changed_lines) AS changed_lines
  FROM prs GROUP BY 1, 2),
held AS MATERIALIZED (
  SELECT lower(l.to_issue) AS issue
  FROM engine_issue_links l JOIN engine_queue d ON lower(d.issue) = lower(l.from_issue)
  WHERE l.kind = 'blocked_by' AND d.status <> 'dropped'
  UNION
  SELECT lower(l.to_issue)
  FROM issue_links l JOIN queue_items d ON lower(d.issue) = lower(l.from_issue)
  WHERE l.kind = 'blocked_by' AND d.status <> 3),
steps AS MATERIALIZED (
  SELECT lower(from_issue) AS issue FROM engine_issue_links WHERE kind = 'step_of'
  UNION SELECT lower(to_issue) FROM engine_issue_links WHERE kind = 'step_of'),
done AS (
  SELECT m.day, h.issue IS NOT NULL AS held, s.issue IS NOT NULL AS step
  FROM v_goal_merged_issues m
  LEFT JOIN held h ON h.issue = lower(m.issue)
  LEFT JOIN steps s ON s.issue = lower(m.issue)),
parts AS (
  SELECT day, 'headless' AS kind, COUNT(*) FILTER (WHERE NOT held) AS features_done,
    SUM(step::INT4) AS steps_done, SUM((held AND NOT step)::INT4) AS dependencies_done
  FROM done GROUP BY 1),
keys AS (
  SELECT day, kind FROM spend UNION SELECT day, kind FROM merged
  UNION SELECT day, kind FROM parts)
SELECT k.day, k.kind, COALESCE(s.cost_usd, 0) AS cost_usd,
  COALESCE(m.merged_prs, 0) AS merged_prs, COALESCE(m.changed_lines, 0) AS changed_lines,
  CASE WHEN m.merged_prs > 0 THEN engine_round(COALESCE(s.cost_usd, 0) / m.merged_prs, 2)
    END AS cost_per_pr,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.features_done, 0) END AS features_done,
  COALESCE(st.start_cost_usd, 0) AS start_cost_usd,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.steps_done, 0) END AS steps_done,
  CASE WHEN k.kind = 'headless' THEN COALESCE(p.dependencies_done, 0) END AS dependencies_done
FROM keys k
LEFT JOIN spend s ON s.day = k.day AND s.kind = k.kind
LEFT JOIN merged m ON m.day = k.day AND m.kind = k.kind
LEFT JOIN starts st ON st.day = k.day AND st.kind = k.kind
LEFT JOIN parts p ON p.day = k.day AND p.kind = k.kind
WHERE k.day IS NOT NULL
ORDER BY k.day DESC, k.kind;

COMMENT ON COLUMN v_output.start_cost_usd IS
  'First call of each top-level session. Codex and Antigravity have no per-call cost and are excluded.';
