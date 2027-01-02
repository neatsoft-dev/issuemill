CREATE VIEW v_goal_merged_issues AS
 WITH own AS (
         SELECT x.issue,
            max(p.merged_at) AS merged_at
           FROM (v_own_prs x
             JOIN v_pr_stats p ON ((lower(p.url) = regexp_replace(x.url, '^https://github\.com/spy4x/ringmaster-next/pull/([0-9]+)$'::text, 'https://github.com/spy4x/ringmaster/pull/\1'::text))))
          WHERE (p.state = 'MERGED'::text)
          GROUP BY x.issue
        ), own_done AS MATERIALIZED (
         SELECT q.issue,
            COALESCE(own.merged_at, q.updated_at) AS at
           FROM (queue_items q
             LEFT JOIN own ON ((own.issue = lower(q.issue))))
          WHERE ((q.last_run_status IS NOT NULL) AND (q.project IN ( SELECT queue_projects.project
                   FROM queue_projects
                  WHERE (NOT queue_projects.shadow))) AND ((q.status = 6) OR ((q.status = 3) AND (q.reason = 'closed'::text) AND ((q.merges IS NOT NULL) OR (q.last_run_status = 2)))))
        )
 SELECT issue,
    engine_local_day(at) AS day,
    at
   FROM ( SELECT q.issue,
            q.updated_at AS at
           FROM engine_queue q
          WHERE ((q.status = 'done'::text) AND (NOT (EXISTS ( SELECT 1
                   FROM own_done o
                  WHERE (lower(o.issue) = lower(q.issue))))))
        UNION ALL
         SELECT own_done.issue,
            own_done.at
           FROM own_done) d;
