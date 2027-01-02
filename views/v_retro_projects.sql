CREATE VIEW v_retro_projects WITH (security_barrier=true) AS
 SELECT project,
    (p.project IS NOT NULL) AS registered,
    (q.shadow IS FALSE) AS live,
    l.max_leads,
    l.updated_at AS limit_updated_at,
    w.weight,
    w.updated_at AS weight_updated_at,
    (s.project IS NOT NULL) AS paused,
    COALESCE(s.updated_at, r.resumed_at) AS pause_updated_at
   FROM (((((( SELECT projects_added.name AS project
           FROM projects_added) p
     FULL JOIN queue_projects q USING (project))
     FULL JOIN project_lead_limits l USING (project))
     FULL JOIN project_priorities w USING (project))
     FULL JOIN project_stops s USING (project))
     LEFT JOIN ( SELECT (audit_events.details ->> 'project'::text) AS project,
            max(audit_events.created_at) AS resumed_at
           FROM audit_events
          WHERE (((audit_events.event_kind)::text = 'project.stop_set'::text) AND ((audit_events.details -> 'new'::text) = 'null'::jsonb))
          GROUP BY (audit_events.details ->> 'project'::text)) r USING (project));
