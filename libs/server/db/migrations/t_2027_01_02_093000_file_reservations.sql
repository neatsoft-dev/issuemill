ALTER TABLE queue_projects ADD COLUMN reserve_files BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE file_reservations (
    id UUID PRIMARY KEY,
    run_id UUID NOT NULL,
    project TEXT NOT NULL,
    branch TEXT NOT NULL,
    path TEXT NOT NULL,
    reserved_at TIMESTAMPTZ(3),
    expires_at TIMESTAMPTZ(3),
    warned_of UUID,
    landed_commit TEXT,
    first_changed_at TIMESTAMPTZ(3),
    conflicted BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE UNIQUE INDEX file_reservations_open ON file_reservations (run_id, path)
    WHERE landed_commit IS NULL;

CREATE INDEX file_reservations_project_path ON file_reservations (project, path)
    WHERE landed_commit IS NULL;
