CREATE VIEW v_ci_waits AS
 WITH waits AS (
         SELECT t.session_id,
            k.kind,
            t.started_at AS at,
            COALESCE((t.duration_ms)::double precision, ((engine_julianday(s.ended_at) - engine_julianday(t.started_at)) * (86400000)::double precision)) AS ms,
            ( SELECT a_1.message_id
                   FROM engine_api_calls a_1
                  WHERE ((a_1.session_id = t.session_id) AND (a_1.at >= t.ended_at))
                  ORDER BY a_1.at
                 LIMIT 1) AS next_call
           FROM ((engine_tool_calls t
             JOIN engine_sessions s ON ((s.id = t.session_id)))
             JOIN v_session_kind k ON ((k.id = t.session_id)))
          WHERE ((t.name = 'Bash'::text) AND (((t.input)::json ->> 'command'::text) ~~* ANY (ARRAY['%gh pr checks%'::text, '%gh run watch%'::text, '%--watch%'::text, '%woodpecker%'::text])))
        )
 SELECT w.session_id,
    w.kind,
    w.at,
    engine_round((w.ms / (1000)::double precision), 1) AS sec,
        CASE
            WHEN (w.next_call IS NULL) THEN (0)::double precision
            ELSE ((a.cost_micros)::double precision / ('1000000'::numeric)::double precision)
        END AS cost_usd
   FROM (waits w
     LEFT JOIN engine_api_calls a ON ((a.message_id = w.next_call)))
  WHERE (w.ms > (0)::double precision)
  ORDER BY w.ms DESC;
