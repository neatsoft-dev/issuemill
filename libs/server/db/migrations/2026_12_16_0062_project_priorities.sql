-- spy4x/ringmaster-next#326: the new engine's own project priorities, which a pass with a live
-- project obeys instead of the mirrored `engine_project_priorities` and project order, since those
-- stop changing once the old engine is off (docs/engine-queue.md, "Set the priorities"). The policy
-- row exists once the priorities are set here; every set writes it and every project's row.
CREATE TABLE project_priorities (
    project TEXT PRIMARY KEY,
    position INT4 NOT NULL CHECK (position >= 0),
    weight INT4 NOT NULL CHECK (weight BETWEEN 0 AND 10),
    focus_until TIMESTAMPTZ(3),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

CREATE TABLE engine_priority_policy (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    mode TEXT NOT NULL CHECK (mode IN ('share', 'strict')),
    wait_hours INT4 NOT NULL CHECK (wait_hours BETWEEN 0 AND 48),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
