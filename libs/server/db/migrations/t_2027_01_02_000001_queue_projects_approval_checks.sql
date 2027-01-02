ALTER TABLE queue_projects ADD COLUMN approval_checks TEXT[] NOT NULL DEFAULT '{}';
