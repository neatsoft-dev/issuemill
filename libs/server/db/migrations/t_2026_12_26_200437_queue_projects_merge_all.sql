-- Existing projects keep waiting for each main push unless the operator opts in.
ALTER TABLE queue_projects ADD COLUMN merge_all BOOLEAN NOT NULL DEFAULT FALSE;
