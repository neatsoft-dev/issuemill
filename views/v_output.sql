CREATE VIEW v_output AS
 WITH either_runs AS (
         SELECT (engine_runs.id)::text AS id
           FROM engine_runs
        UNION
         SELECT (v_run_reports.id)::text AS id
           FROM v_run_reports
        ), run_costs AS (
         SELECT (v_run_reports.id)::text AS id,
            engine_local_day(v_run_reports.started_at) AS day,
            COALESCE(v_run_reports.cost_micros, v_run_reports.estimate_micros) AS cost_micros
           FROM v_run_reports
          WHERE (v_run_reports.provider = ANY (ARRAY[2, 3]))
        ), calls AS (
         SELECT engine_local_day(a.at) AS day,
                CASE
                    WHEN (r.id IS NULL) THEN 'interactive'::text
                    ELSE 'headless'::text
                END AS kind,
            a.session_id,
            a.at,
            a.message_id,
            a.cost_micros
           FROM (engine_api_calls a
             LEFT JOIN either_runs r ON ((r.id = split_part(a.session_id, ':'::text, 1))))
          WHERE (NOT (EXISTS ( SELECT 1
                   FROM run_costs c
                  WHERE (c.id = r.id))))
        ), spend AS (
         SELECT costs.day,
            costs.kind,
            ((sum(costs.cost_micros))::double precision / ('1000000'::numeric)::double precision) AS cost_usd
           FROM ( SELECT calls.day,
                    calls.kind,
                    calls.cost_micros
                   FROM calls
                UNION ALL
                 SELECT run_costs.day,
                    'headless'::text,
                    run_costs.cost_micros
                   FROM run_costs) costs
          GROUP BY costs.day, costs.kind
        ), starts AS (
         SELECT first_calls.day,
            first_calls.kind,
            ((sum(first_calls.cost_micros))::double precision / ('1000000'::numeric)::double precision) AS start_cost_usd
           FROM ( SELECT calls.day,
                    calls.kind,
                    calls.cost_micros,
                    row_number() OVER (PARTITION BY calls.session_id ORDER BY calls.at, (calls.message_id COLLATE "C")) AS n
                   FROM calls
                  WHERE (strpos(calls.session_id, ':'::text) = 0)) first_calls
          WHERE (first_calls.n = 1)
          GROUP BY first_calls.day, first_calls.kind
        ), creator AS (
         SELECT engine_session_prs.url,
            split_part(engine_session_prs.session_id, ':'::text, 1) AS root,
            row_number() OVER (PARTITION BY engine_session_prs.url ORDER BY engine_session_prs.at, (engine_session_prs.session_id COLLATE "C")) AS n
           FROM engine_session_prs
        ), prs AS (
         SELECT min(p_1.merged_at) AS merged_at,
            max((p_1.additions + p_1.deletions)) AS changed_lines,
            bool_or(((r.id IS NOT NULL) OR (x.url IS NOT NULL))) AS headless
           FROM (((engine_pr_stats p_1
             LEFT JOIN creator c ON (((c.url = p_1.url) AND (c.n = 1))))
             LEFT JOIN either_runs r ON ((r.id = c.root)))
             LEFT JOIN ( SELECT DISTINCT v_own_prs.url
                   FROM v_own_prs) x ON ((x.url = lower(p_1.url))))
          WHERE ((p_1.state = 'MERGED'::text) AND ((c.url IS NOT NULL) OR (x.url IS NOT NULL)))
          GROUP BY COALESCE(p_1.merge_commit, lower(p_1.repo)), p_1.number
        ), merged AS (
         SELECT engine_local_day(prs.merged_at) AS day,
                CASE
                    WHEN prs.headless THEN 'headless'::text
                    ELSE 'interactive'::text
                END AS kind,
            count(*) AS merged_prs,
            sum(prs.changed_lines) AS changed_lines
           FROM prs
          GROUP BY (engine_local_day(prs.merged_at)),
                CASE
                    WHEN prs.headless THEN 'headless'::text
                    ELSE 'interactive'::text
                END
        ), held AS MATERIALIZED (
         SELECT lower(l.to_issue) AS issue
           FROM (engine_issue_links l
             JOIN engine_queue d ON ((lower(d.issue) = lower(l.from_issue))))
          WHERE ((l.kind = 'blocked_by'::text) AND (d.status <> 'dropped'::text))
        UNION
         SELECT lower(l.to_issue) AS lower
           FROM (issue_links l
             JOIN queue_items d ON ((lower(d.issue) = lower(l.from_issue))))
          WHERE ((l.kind = 'blocked_by'::text) AND (d.status <> 3))
        ), steps AS MATERIALIZED (
         SELECT lower(engine_issue_links.from_issue) AS issue
           FROM engine_issue_links
          WHERE (engine_issue_links.kind = 'step_of'::text)
        UNION
         SELECT lower(engine_issue_links.to_issue) AS lower
           FROM engine_issue_links
          WHERE (engine_issue_links.kind = 'step_of'::text)
        ), done AS (
         SELECT m_1.day,
            (h.issue IS NOT NULL) AS held,
            (s_1.issue IS NOT NULL) AS step
           FROM ((v_goal_merged_issues m_1
             LEFT JOIN held h ON ((h.issue = lower(m_1.issue))))
             LEFT JOIN steps s_1 ON ((s_1.issue = lower(m_1.issue))))
        ), parts AS (
         SELECT done.day,
            'headless'::text AS kind,
            count(*) FILTER (WHERE (NOT done.held)) AS features_done,
            sum((done.step)::integer) AS steps_done,
            sum(((done.held AND (NOT done.step)))::integer) AS dependencies_done
           FROM done
          GROUP BY done.day
        ), keys AS (
         SELECT spend.day,
            spend.kind
           FROM spend
        UNION
         SELECT merged.day,
            merged.kind
           FROM merged
        UNION
         SELECT parts.day,
            parts.kind
           FROM parts
        )
 SELECT k.day,
    k.kind,
    COALESCE(s.cost_usd, (0)::double precision) AS cost_usd,
    COALESCE(m.merged_prs, (0)::bigint) AS merged_prs,
    COALESCE(m.changed_lines, (0)::bigint) AS changed_lines,
        CASE
            WHEN (m.merged_prs > 0) THEN engine_round((COALESCE(s.cost_usd, (0)::double precision) / (m.merged_prs)::double precision), 2)
            ELSE NULL::double precision
        END AS cost_per_pr,
        CASE
            WHEN (k.kind = 'headless'::text) THEN COALESCE(p.features_done, (0)::bigint)
            ELSE NULL::bigint
        END AS features_done,
    COALESCE(st.start_cost_usd, (0)::double precision) AS start_cost_usd,
        CASE
            WHEN (k.kind = 'headless'::text) THEN COALESCE(p.steps_done, (0)::bigint)
            ELSE NULL::bigint
        END AS steps_done,
        CASE
            WHEN (k.kind = 'headless'::text) THEN COALESCE(p.dependencies_done, (0)::bigint)
            ELSE NULL::bigint
        END AS dependencies_done
   FROM ((((keys k
     LEFT JOIN spend s ON (((s.day = k.day) AND (s.kind = k.kind))))
     LEFT JOIN merged m ON (((m.day = k.day) AND (m.kind = k.kind))))
     LEFT JOIN starts st ON (((st.day = k.day) AND (st.kind = k.kind))))
     LEFT JOIN parts p ON (((p.day = k.day) AND (p.kind = k.kind))))
  WHERE (k.day IS NOT NULL)
  ORDER BY k.day DESC, k.kind;

COMMENT ON COLUMN v_output.start_cost_usd IS 'First call of each top-level session. Codex and Antigravity have no per-call cost and are excluded.';
