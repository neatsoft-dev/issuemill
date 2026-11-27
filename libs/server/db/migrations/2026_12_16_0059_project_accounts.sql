-- spy4x/ringmaster-next#358: each project runs on one Claude account (docs/engine-projects.md, "Set
-- the account"). An account is a profile name with a token file `~/.config/claude-<name>/token` on
-- the engine's host; the token itself is never stored here.

-- The account each project runs on. A project without a row runs on `personal`, the machine's
-- login before this change, so every existing project keeps today's behaviour; adding a project
-- writes its row.
CREATE TABLE project_accounts (
    project TEXT PRIMARY KEY,
    account TEXT NOT NULL CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    -- The id of the account that set it, NULL never: adding a project or setting it needs a person.
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- The accounts on offer: the profiles whose token file the dispatcher last found non-empty. The
-- dispatcher replaces the set whenever it changes.
CREATE TABLE engine_accounts (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    seen_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);

-- One usage reading per account instead of one for the engine. The reading so far was taken on
-- the default login, which is `personal`.
ALTER TABLE engine_usage ADD COLUMN account TEXT NOT NULL DEFAULT 'personal';
ALTER TABLE engine_usage DROP CONSTRAINT engine_usage_pkey;
ALTER TABLE engine_usage DROP COLUMN id;
ALTER TABLE engine_usage ALTER COLUMN account DROP DEFAULT;
ALTER TABLE engine_usage ADD PRIMARY KEY (account);

-- The account a run signed in as. Runs before this change ran on the default login: `personal`.
ALTER TABLE runs ADD COLUMN account TEXT NOT NULL DEFAULT 'personal';
