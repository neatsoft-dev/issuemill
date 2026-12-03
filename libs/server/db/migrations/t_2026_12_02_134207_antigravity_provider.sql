-- spy4x/ringmaster#698: 3 is Antigravity, the third coding agent an account can sign in to
-- (docs/engine-providers.md).
ALTER TABLE engine_accounts DROP CONSTRAINT engine_accounts_provider_check,
    ADD CONSTRAINT engine_accounts_provider_check CHECK (provider BETWEEN 1 AND 3);
ALTER TABLE runs DROP CONSTRAINT runs_provider_check,
    ADD CONSTRAINT runs_provider_check CHECK (provider BETWEEN 1 AND 3);
