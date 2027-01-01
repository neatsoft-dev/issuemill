-- The retro reads current settings without stop reasons, actors or audit details.
CREATE VIEW v_retro_projects WITH (security_barrier) AS
SELECT project, p.project IS NOT NULL AS registered, q.shadow IS FALSE AS live,
    l.max_leads, l.updated_at AS limit_updated_at,
    w.weight, w.updated_at AS weight_updated_at,
    s.project IS NOT NULL AS paused, COALESCE(s.updated_at, r.resumed_at) AS pause_updated_at
FROM (SELECT name AS project FROM projects_added) p
FULL JOIN queue_projects q USING (project)
FULL JOIN project_lead_limits l USING (project)
FULL JOIN project_priorities w USING (project)
FULL JOIN project_stops s USING (project)
LEFT JOIN (
    -- Resuming removes the stop row. Only a recorded resume supplies a time in its absence.
    SELECT details->>'project' AS project, max(created_at) AS resumed_at
    FROM audit_events
    WHERE event_kind = 'project.stop_set' AND details->'new' = 'null'::jsonb
    GROUP BY details->>'project'
) r USING (project);
