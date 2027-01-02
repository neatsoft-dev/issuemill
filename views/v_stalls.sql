CREATE VIEW v_stalls AS
 SELECT g.session_id,
    g.from_at,
    g.to_at,
    g.gap_sec,
    k.kind
   FROM (( SELECT engine_message_times.session_id,
            lag(engine_message_times.at) OVER w AS from_at,
            engine_message_times.at AS to_at,
            engine_round(((engine_julianday(engine_message_times.at) - engine_julianday(lag(engine_message_times.at) OVER w)) * (86400)::double precision)) AS gap_sec
           FROM engine_message_times
          WINDOW w AS (PARTITION BY engine_message_times.session_id ORDER BY engine_message_times.at)) g
     JOIN v_session_kind k ON ((k.id = g.session_id)))
  WHERE (g.gap_sec >= (600)::double precision)
  ORDER BY g.gap_sec DESC;
