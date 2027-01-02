CREATE VIEW v_lead_limits AS
 SELECT project,
    max_leads
   FROM project_lead_limits;
