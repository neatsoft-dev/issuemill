-- spy4x/ringmaster#697: an account signs in to one coding agent, and a run records the agent it
-- started (docs/engine-providers.md). 1 Claude Code, 2 Codex. Every account and run so far is
-- Claude Code's.
ALTER TABLE engine_accounts ADD COLUMN provider INT2 NOT NULL DEFAULT 1
    CONSTRAINT engine_accounts_provider_check CHECK (provider BETWEEN 1 AND 2);
ALTER TABLE runs ADD COLUMN provider INT2 NOT NULL DEFAULT 1
    CONSTRAINT runs_provider_check CHECK (provider BETWEEN 1 AND 2);
