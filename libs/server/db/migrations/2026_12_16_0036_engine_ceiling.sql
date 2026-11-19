-- spy4x/ringmaster-next#206: the new engine's own lead ceiling, which a pass with a live project
-- obeys instead of the mirrored `max_leads`, since that stops changing once the old engine is off
-- (docs/engine-projects.md). 0 is no ceiling, as in the old engine. One row at most; without one
-- the mirrored ceiling holds.
CREATE TABLE engine_ceiling (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    max_leads INT4 NOT NULL CHECK (max_leads BETWEEN 0 AND 99),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
