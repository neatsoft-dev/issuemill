-- spy4x/ringmaster-next#365: a run refused at the usage limit holds only its account
-- (docs/engine-queue.md, "A refusal at the usage limit").

-- The last limit refusal of each account: no run of it starts before `until`.
CREATE TABLE engine_account_holds (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    until TIMESTAMPTZ(3) NOT NULL,
    -- The run Anthropic refused.
    run_id UUID NOT NULL,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- 11 limited: Anthropic refused the run at its account's usage limit. It costs its item no
-- attempt and does not count toward the failure pause.
ALTER TABLE runs DROP CONSTRAINT runs_status_check;
ALTER TABLE runs ADD CONSTRAINT runs_status_check CHECK (status BETWEEN 1 AND 11);
