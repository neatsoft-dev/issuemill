-- spy4x/issuemill#937: two failed lead runs hold only their own account, no longer the whole
-- engine (docs/engine-pause.md, "A failing account is held").

-- NULL: a limit refusal's hold. Set: a hold after two failed lead runs, of this many milliseconds,
-- which the next such hold doubles.
ALTER TABLE engine_account_holds
    ADD COLUMN failures_wait_ms INTEGER CHECK (failures_wait_ms > 0);
