-- When each merged issue landed (`at`), the instant its `day` comes from, so the daily report can
-- take the issues of a window that is no engine day (spy4x/issuemill#2286). Rows, `issue` and `day`
-- stay as they were, and so does `v_goal_merged`.
CREATE OR REPLACE VIEW v_goal_merged_issues AS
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
    AND (q.status = 6 OR (q.status = 3 AND q.reason = 'closed'
      AND (q.merges IS NOT NULL OR q.last_run_status = 2))))
SELECT d.issue, engine_local_day(d.at) AS day, d.at FROM (
  SELECT q.issue, q.updated_at AS at FROM engine_queue q WHERE q.status = 'done'
    AND NOT EXISTS (SELECT 1 FROM own_done o WHERE lower(o.issue) = lower(q.issue))
  UNION ALL
  SELECT issue, at FROM own_done) d;
