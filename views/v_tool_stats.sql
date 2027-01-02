CREATE VIEW v_tool_stats AS
 SELECT name AS tool,
    count(*) AS calls,
    sum(COALESCE((is_error)::integer, 0)) AS errors,
    engine_round(((sum(duration_ms))::double precision / (1000)::double precision), 1) AS total_sec,
    engine_round((((sum(duration_ms))::double precision / (count(duration_ms))::double precision) / (1000)::double precision), 1) AS avg_sec,
    engine_round(((max(duration_ms))::double precision / (1000)::double precision), 1) AS max_sec
   FROM engine_tool_calls
  GROUP BY name
  ORDER BY (engine_round(((sum(duration_ms))::double precision / (1000)::double precision), 1)) DESC NULLS LAST;
