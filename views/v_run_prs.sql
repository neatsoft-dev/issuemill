CREATE VIEW v_run_prs AS
 SELECT named.run_id,
    named.account,
    named.ended_at,
    COALESCE(found.part[1], found.part[2]) AS repo,
    (found.part[3])::integer AS number
   FROM (( SELECT o.id AS run_id,
            o.account,
            o.ended_at,
            (e.value #>> '{}'::text[]) AS pr
           FROM (runs o
             CROSS JOIN LATERAL jsonb_array_elements(
                CASE
                    WHEN (jsonb_typeof((o.result -> 'prs'::text)) = 'array'::text) THEN (o.result -> 'prs'::text)
                    ELSE '[]'::jsonb
                END) e(value))
          WHERE (jsonb_typeof(e.value) = 'string'::text)
        UNION ALL
         SELECT o.id,
            o.account,
            o.ended_at,
            (m.value ->> 'pr'::text)
           FROM (runs o
             CROSS JOIN LATERAL jsonb_array_elements(
                CASE
                    WHEN (jsonb_typeof((o.result -> 'merge'::text)) = 'array'::text) THEN (o.result -> 'merge'::text)
                    ELSE '[]'::jsonb
                END) m(value))) named
     CROSS JOIN LATERAL regexp_match(TRIM(BOTH FROM named.pr), '^(?:https://github\.com/([^/#[:space:]]+/[^/#[:space:]]+)/pull/|([^/#[:space:]]+/[^/#[:space:]]+)#)([0-9]{1,9})$'::text, 'i'::text) found(part))
  WHERE ((length(named.pr) <= 250) AND (found.part IS NOT NULL))
UNION ALL
 SELECT p.run_id,
    h.account,
    h.ended_at,
    p.repo,
    p.number
   FROM (retained_run_prs p
     JOIN retained_runs h ON ((h.id = p.run_id)))
  WHERE (NOT (EXISTS ( SELECT 1
           FROM runs r
          WHERE (r.id = h.id))));
