CREATE VIEW v_run_reports AS
 SELECT runs.id,
    runs.issue,
    runs.cwd,
    runs.account,
    runs.mode,
    runs.status,
    runs.provider,
    runs.started_at,
    runs.ended_at,
    runs.cost_micros,
    runs.estimate_micros,
    runs.cause,
    (runs.name = 'chat'::text) AS is_chat,
        CASE
            WHEN (jsonb_typeof((runs.result -> 'merge'::text)) = 'array'::text) THEN (jsonb_array_length((runs.result -> 'merge'::text)) > 0)
            ELSE false
        END AS has_merge
   FROM runs
UNION ALL
 SELECT h.id,
    h.issue,
    h.cwd,
    h.account,
    h.mode,
    h.status,
    h.provider,
    h.started_at,
    h.ended_at,
    h.cost_micros,
    h.estimate_micros,
    h.cause,
    h.is_chat,
    h.has_merge
   FROM retained_runs h
  WHERE (NOT (EXISTS ( SELECT 1
           FROM runs r
          WHERE (r.id = h.id))));
