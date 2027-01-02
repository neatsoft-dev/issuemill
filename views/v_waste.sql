CREATE VIEW v_waste AS
 WITH repeats AS (
         SELECT engine_tool_calls.session_id,
            (count(*) - count(DISTINCT ROW(engine_tool_calls.name, engine_tool_calls.input))) AS repeated_calls
           FROM engine_tool_calls
          GROUP BY engine_tool_calls.session_id
        )
 SELECT s.id AS session_id,
    s.cost_usd,
    COALESCE(x.repeated_calls, (0)::bigint) AS repeated_calls,
    s.tool_errors AS failed_calls,
    s.review_rounds,
    s.rework,
    s.restarts,
    s.ci_wait_sec,
        CASE
            WHEN (s.prs > 0) THEN engine_round((s.cost_usd / (s.prs)::double precision), 2)
            ELSE NULL::double precision
        END AS cost_per_pr,
    s.kind,
    s.started_at
   FROM (v_sessions s
     LEFT JOIN repeats x ON ((x.session_id = s.id)))
  ORDER BY s.cost_usd DESC NULLS LAST;
