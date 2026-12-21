-- Keep the imported registration order. Projects added here follow it by name.
ALTER TABLE projects_added ADD COLUMN IF NOT EXISTS position INT4;
INSERT INTO projects_added (name, repo, added_at, position)
SELECT name, repo, added_at, position FROM engine_projects
ON CONFLICT (name) DO NOTHING;

-- The old engine recorded no user id. Keep the time of the last change.
ALTER TABLE project_lead_limits ALTER COLUMN updated_by DROP NOT NULL;
INSERT INTO project_lead_limits (project, max_leads, updated_at)
SELECT project, max_leads, updated_at FROM engine_project_limits
ON CONFLICT (project) DO NOTHING;

CREATE OR REPLACE VIEW v_lead_limits AS
SELECT project, max_leads FROM project_lead_limits;
