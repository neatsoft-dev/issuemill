-- spy4x/ringmaster#201: lead limits set in this instance (docs/engine-projects.md). The old
-- engine's limits stay mirrored into `engine_project_limits`, which the mirror overwrites, so a
-- limit set here goes into a table of its own and wins over the mirrored one on every page.

CREATE TABLE project_lead_limits (
    project TEXT PRIMARY KEY,
    -- 0 is "Off"; 10 is the old engine's `AGENT_RUN_MAX_PROJECT_LEADS` (`MAX_PROJECT_LEADS`).
    max_leads INT4 NOT NULL CHECK (max_leads BETWEEN 0 AND 10),
    -- The id of the account that set it. No foreign key, like every engine table, so the engine
    -- tables stand alone; the audit row keeps who and when too.
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The lead limit each page shows: this instance's row when there is one, else the mirrored one.
-- A project in neither has lead limit 0. The dispatcher and the queue mirror read
-- `engine_project_limits` only, until the handover (docs/engine-queue.md).
CREATE VIEW v_lead_limits AS
SELECT project, max_leads FROM project_lead_limits
UNION ALL
SELECT m.project, m.max_leads FROM engine_project_limits m
WHERE NOT EXISTS (SELECT 1 FROM project_lead_limits o WHERE o.project = m.project);
