CREATE VIEW v_session_kind AS
 SELECT s.id,
    COALESCE(s.parent_id, (r.parent)::text) AS parent_id,
    COALESCE(o.id, r.id) AS run_id,
        CASE
            WHEN s.is_subagent THEN 'subagent'::text
            WHEN (COALESCE(o.id, r.id) IS NOT NULL) THEN 'headless'::text
            ELSE 'interactive'::text
        END AS kind
   FROM ((engine_sessions s
     LEFT JOIN engine_runs r ON (((r.id)::text = s.id)))
     LEFT JOIN v_run_reports o ON (((o.id)::text = s.id)));
