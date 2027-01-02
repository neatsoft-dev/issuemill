CREATE VIEW v_daily_spend AS
 SELECT engine_local_day(a.at) AS day,
    k.kind,
    count(DISTINCT a.session_id) AS sessions,
    ((sum(a.cost_micros))::double precision / ('1000000'::numeric)::double precision) AS cost_usd
   FROM (engine_api_calls a
     JOIN v_session_kind k ON ((k.id = a.session_id)))
  GROUP BY (engine_local_day(a.at)), k.kind
  ORDER BY (engine_local_day(a.at)) DESC, k.kind;
