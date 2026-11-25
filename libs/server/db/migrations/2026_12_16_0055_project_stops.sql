-- spy4x/ringmaster-next#325: a project stopped from the API (docs/engine-projects.md, "Stop a
-- project"). A pass with a live project starts no run in a stopped project; runs already going go
-- on. One row per stopped project; clearing the stop deletes it.
CREATE TABLE project_stops (
    project TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
