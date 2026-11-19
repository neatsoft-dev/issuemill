-- spy4x/ringmaster-next#271: the new engine's own load-hold limits, which a pass with a live project
-- obeys instead of the mirrored `cpu_pressure_percent`, `ci_pending_limit`,
-- `cpu_pressure_other_percent`, `ci_pending_other_limit` and `load_finish_cap`, since those stop
-- changing once the old engine is off (docs/engine-queue.md, "Set the load limits"). 0 turns a
-- limit off, as in the old engine. One row at most; without one the mirrored limits hold.
CREATE TABLE engine_load_limits (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    pressure INT4 NOT NULL CHECK (pressure BETWEEN 0 AND 100),
    ci INT4 NOT NULL CHECK (ci BETWEEN 0 AND 99),
    pressure_other INT4 NOT NULL CHECK (pressure_other BETWEEN 0 AND 100),
    ci_other INT4 NOT NULL CHECK (ci_other BETWEEN 0 AND 99),
    finish_cap INT4 NOT NULL CHECK (finish_cap BETWEEN 0 AND 99),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
