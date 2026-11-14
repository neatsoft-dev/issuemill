-- spy4x/ringmaster#204: the daily budget set in this instance (docs/engine-overview.md, "Set the
-- daily budget"). The old engine's budget stays mirrored into `engine_meta.daily_budget_usd`,
-- which the mirror overwrites, so a budget set here goes into a table of its own, with no
-- `engine_` prefix so no mirrored table can take its name, and wins over the mirrored one on every
-- page. The dispatcher and the tick read `engine_meta` only, until the handover
-- (docs/engine-queue.md).

CREATE TABLE daily_budget (
    -- Always TRUE: the table holds one row at most.
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    -- Whole dollars; 1000 is the old engine's highest budget (`MAX_DAILY_BUDGET_USD`).
    usd INT4 NOT NULL CHECK (usd BETWEEN 0 AND 1000),
    -- The id of the account that set it. No foreign key, like every engine table, so the engine
    -- tables stand alone; the audit row keeps who and when too.
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
