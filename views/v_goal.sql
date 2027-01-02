CREATE VIEW v_goal AS
 WITH done AS (
         SELECT v_goal_merged.day,
            v_goal_merged.merged_issues
           FROM v_goal_merged
        ), own_runs AS (
         SELECT o_1.id,
            o_1.issue,
            o_1.cwd,
            o_1.account,
            o_1.mode,
            o_1.status,
            o_1.provider,
            o_1.started_at,
            o_1.ended_at,
            o_1.cost_micros,
            o_1.estimate_micros,
            o_1.cause,
            o_1.is_chat,
            o_1.has_merge
           FROM v_run_reports o_1
          WHERE (NOT (EXISTS ( SELECT 1
                   FROM engine_runs r
                  WHERE (r.id = o_1.id))))
        ), spend AS (
         SELECT engine_local_day(u.started_at) AS day,
            ((sum(u.cost_micros))::double precision / ('1000000'::numeric)::double precision) AS cost_usd
           FROM ( SELECT engine_runs.started_at,
                    engine_runs.cost_micros
                   FROM engine_runs
                UNION ALL
                 SELECT own_runs.started_at,
                    COALESCE(own_runs.cost_micros, own_runs.estimate_micros) AS "coalesce"
                   FROM own_runs) u
          GROUP BY (engine_local_day(u.started_at))
        ), rounds AS (
         SELECT engine_local_day(v_sessions.started_at) AS day,
            sum(v_sessions.review_rounds) AS rounds,
            sum(v_sessions.prs) AS prs
           FROM v_sessions
          WHERE (v_sessions.kind = 'headless'::text)
          GROUP BY (engine_local_day(v_sessions.started_at))
        ), reverts AS (
         SELECT engine_local_day(engine_pr_stats.merged_at) AS day,
            count(*) AS reverts
           FROM engine_pr_stats
          WHERE ((engine_pr_stats.state = 'MERGED'::text) AND (engine_pr_stats.title ~~* 'revert%'::text))
          GROUP BY (engine_local_day(engine_pr_stats.merged_at))
        ), red AS (
         SELECT engine_local_day(settled.merged_at) AS day,
            (count(*))::numeric AS red_main
           FROM ( SELECT v_pr_stats.merged_at,
                    v_pr_stats.main_ci,
                    lag(v_pr_stats.main_ci) OVER (PARTITION BY v_pr_stats.repo ORDER BY v_pr_stats.merged_at, (v_pr_stats.url COLLATE "C")) AS before
                   FROM v_pr_stats
                  WHERE ((v_pr_stats.state = 'MERGED'::text) AND (v_pr_stats.merged_at IS NOT NULL) AND (v_pr_stats.main_ci = ANY (ARRAY['success'::text, 'failure'::text, 'error'::text])))) settled
          WHERE ((settled.main_ci = ANY (ARRAY['failure'::text, 'error'::text])) AND ((settled.before IS NULL) OR (settled.before = 'success'::text)))
          GROUP BY (engine_local_day(settled.merged_at))
        ), lead_runs AS (
         SELECT engine_local_day(u.started_at) AS day,
                CASE
                    WHEN ((u.status = 'parked'::text) AND u.has_merge) THEN 'handed'::text
                    ELSE u.status
                END AS outcome
           FROM ( SELECT engine_runs.started_at,
                    engine_runs.status,
                        CASE
                            WHEN (jsonb_typeof((engine_runs.result -> 'merge'::text)) = 'array'::text) THEN (jsonb_array_length((engine_runs.result -> 'merge'::text)) > 0)
                            ELSE false
                        END AS has_merge
                   FROM engine_runs
                  WHERE ((engine_runs.parent IS NULL) AND (engine_runs.mode = 3))
                UNION ALL
                 SELECT own_runs.started_at,
                    (ARRAY['running'::text, 'done'::text, 'parked'::text, 'blocked'::text, 'waiting'::text, 'failed'::text, 'timeout'::text, 'budget'::text, 'turns'::text, 'stopped'::text])[own_runs.status] AS "array",
                    own_runs.has_merge
                   FROM own_runs
                  WHERE (own_runs.mode = 3)) u
        ), outcomes AS (
         SELECT lead_runs.day,
            count(*) FILTER (WHERE (lead_runs.outcome = 'done'::text)) AS runs_done,
            count(*) FILTER (WHERE (lead_runs.outcome = 'handed'::text)) AS runs_handed,
            count(*) FILTER (WHERE (lead_runs.outcome = 'parked'::text)) AS runs_parked,
            count(*) FILTER (WHERE (lead_runs.outcome = 'waiting'::text)) AS runs_waiting,
            count(*) FILTER (WHERE (lead_runs.outcome = 'blocked'::text)) AS runs_blocked
           FROM lead_runs
          GROUP BY lead_runs.day
        ), days AS (
         SELECT done_1.day
           FROM done done_1
        UNION
         SELECT spend_1.day
           FROM spend spend_1
        UNION
         SELECT rounds_1.day
           FROM rounds rounds_1
        UNION
         SELECT reverts_1.day
           FROM reverts reverts_1
        UNION
         SELECT red_1.day
           FROM red red_1
        UNION
         SELECT outcomes_1.day
           FROM outcomes outcomes_1
        UNION
         SELECT v_output.day
           FROM v_output
          WHERE (v_output.kind = 'headless'::text)
        )
 SELECT days.day,
    COALESCE(done.merged_issues, (0)::bigint) AS merged_issues,
    COALESCE(spend.cost_usd, (0)::double precision) AS cost_usd,
        CASE
            WHEN (spend.cost_usd > (0)::double precision) THEN engine_round(((COALESCE(done.merged_issues, (0)::bigint))::double precision / spend.cost_usd), 4)
            ELSE NULL::double precision
        END AS issues_per_dollar,
    COALESCE(reverts.reverts, (0)::bigint) AS reverts,
        CASE
            WHEN (rounds.prs > (0)::numeric) THEN engine_round(((rounds.rounds)::double precision / (rounds.prs)::double precision), 2)
            ELSE NULL::double precision
        END AS reviewer_rounds_per_pr,
    COALESCE(o.merged_prs, (0)::bigint) AS merged_prs,
    COALESCE(o.changed_lines, (0)::bigint) AS changed_lines,
        CASE
            WHEN (o.merged_prs > 0) THEN engine_round((COALESCE(spend.cost_usd, (0)::double precision) / (o.merged_prs)::double precision), 2)
            ELSE NULL::double precision
        END AS cost_per_pr,
    COALESCE(o.features_done, (0)::bigint) AS features_done,
    COALESCE(o.start_cost_usd, (0)::double precision) AS start_cost_usd,
    COALESCE(red.red_main, (0)::numeric) AS red_main,
    COALESCE(outcomes.runs_done, (0)::bigint) AS runs_done,
    COALESCE(outcomes.runs_handed, (0)::bigint) AS runs_handed,
    COALESCE(outcomes.runs_parked, (0)::bigint) AS runs_parked,
    COALESCE(outcomes.runs_waiting, (0)::bigint) AS runs_waiting,
    COALESCE(outcomes.runs_blocked, (0)::bigint) AS runs_blocked
   FROM (((((((days
     LEFT JOIN done ON ((done.day = days.day)))
     LEFT JOIN spend ON ((spend.day = days.day)))
     LEFT JOIN rounds ON ((rounds.day = days.day)))
     LEFT JOIN reverts ON ((reverts.day = days.day)))
     LEFT JOIN red ON ((red.day = days.day)))
     LEFT JOIN outcomes ON ((outcomes.day = days.day)))
     LEFT JOIN v_output o ON (((o.day = days.day) AND (o.kind = 'headless'::text))))
  WHERE (days.day IS NOT NULL)
  ORDER BY days.day DESC;
