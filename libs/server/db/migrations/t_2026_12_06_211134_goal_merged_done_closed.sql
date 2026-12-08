-- spy4x/ringmaster#474: a lead run that ended done while GitHub still showed its issue open (it
-- closed a moment later, or the read failed) requeues the item, and the next tick drops it as
-- closed. `v_goal_merged` counted such a row only with merges on it, so the merged issue was lost.
-- A row dropped as closed whose last run ended done (`last_run_status` 2) now counts too. Every
-- column and type stays as it was (docs/engine-mirror-views.md).

-- An issue or a run in both engines counts once, as the mirror's. A new-engine issue is merged
-- when a run of its own ended on it (`last_run_status`, NULL on a carried-over row) in a live
-- project and it is done, or dropped as closed after its last run ended done or with a parked
-- run's merges still on it: the run finished or the tick merged, and GitHub closed the issue. It
-- lands on the day the last merged PR the new engine names for it merged, or on the day its row
-- was last updated when it names none. A PR it names matches `v_pr_stats` by repository and
-- number, `spy4x/ringmaster-next` read as `spy4x/ringmaster`.
CREATE OR REPLACE VIEW v_goal_merged AS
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
SELECT engine_local_day(at) AS day, COUNT(*) AS merged_issues FROM (
  SELECT q.updated_at AS at FROM engine_queue q WHERE q.status = 'done'
    AND NOT EXISTS (SELECT 1 FROM own_done o WHERE lower(o.issue) = lower(q.issue))
  UNION ALL
  SELECT at FROM own_done) d
GROUP BY 1;
