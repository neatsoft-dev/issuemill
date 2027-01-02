CREATE VIEW v_slow_steps AS
 SELECT t.session_id,
    t.started_at AS at,
    t.name AS tool,
    s.project,
    r.id AS run_id,
    r.issue AS run_issue,
    substr(COALESCE(((t.input)::json ->> 'description'::text), ((t.input)::json ->> 'command'::text), ((t.input)::json ->> 'file_path'::text), ((t.input)::json ->> 'pattern'::text), ((t.input)::json ->> 'query'::text), ((t.input)::json ->> 'url'::text)), 1, 120) AS summary,
    engine_round(((t.duration_ms)::double precision / (1000)::double precision), 1) AS sec,
    COALESCE((t.is_error)::integer, 0) AS is_error
   FROM ((engine_tool_calls t
     JOIN engine_sessions s ON ((s.id = t.session_id)))
     LEFT JOIN engine_runs r ON (((r.id)::text = s.transcript_session)))
  WHERE (t.duration_ms IS NOT NULL)
  ORDER BY t.duration_ms DESC;
