-- spy4x/issuemill#2125: the owner's pause of one account (docs/engine-pause.md, "Pause one
-- account"). Its own table, never `engine_account_holds`, whose rows the engine's automatic holds
-- overwrite and delete. A row means paused until `until`, or with no end when it is NULL.
CREATE TABLE IF NOT EXISTS engine_account_pauses (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    reason TEXT NOT NULL CHECK (reason <> ''),
    until TIMESTAMPTZ(3),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
