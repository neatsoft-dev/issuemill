CREATE VIEW v_own_prs AS
 SELECT lower(r.issue) AS issue,
    ((('https://github.com/'::text || lower(p.repo)) || '/pull/'::text) || p.number) AS url
   FROM (v_run_prs p
     JOIN v_run_reports r ON ((r.id = p.run_id)))
UNION
 SELECT lower(q.issue) AS issue,
    lower(regexp_replace(TRIM(BOTH FROM (m.value ->> 'pr'::text)), '^([^/#[:space:]]+/[^/#[:space:]]+)#([0-9]+)$'::text, 'https://github.com/\1/pull/\2'::text)) AS url
   FROM (queue_items q
     CROSS JOIN LATERAL jsonb_array_elements(
        CASE
            WHEN (jsonb_typeof(q.merges) = 'array'::text) THEN q.merges
            ELSE '[]'::jsonb
        END) m(value))
  WHERE ((m.value ->> 'pr'::text) IS NOT NULL);
