-- spy4x/ringmaster-next#375: a group owns its Claude accounts and its projects, and a project runs
-- only on an account of its own group (docs/engine-projects.md, "Groups").

-- The group each Claude account belongs to. Never written by the dispatcher, which rewrites
-- `engine_accounts`: an account it finds with no row here belongs to no group and is offered to no
-- project until an administrator assigns it. A group's hard delete takes its accounts' rows, and
-- with them its projects' (below): those projects then run nothing, never on another account.
CREATE TABLE account_groups (
    account TEXT PRIMARY KEY CHECK (account ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    -- The person who assigned it; the migration writes the owner's id.
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    -- The target of `project_accounts`' pair below.
    UNIQUE (account, group_id)
);
CREATE INDEX idx_account_groups_group ON account_groups (group_id);

-- Each project's row gains its group. The pair (account, group) must be an account of that group,
-- so no write can put a project on another group's account. Moving an account to another group
-- while a project is on it fails the same way: the pair would point at nothing.
ALTER TABLE project_accounts ADD COLUMN group_id UUID;

-- Every existing account and project goes to the owner's group: the oldest live group of the
-- oldest live administrator, created as "Personal" when they own none. Every project keeps the
-- account it has; a registered project without a row gets `personal`, the account it ran on, so
-- nothing that runs changes account. A database with no engine data and no administrator (a fresh
-- one) gets nothing; one with engine data and no administrator fails here, loudly.
DO $$
DECLARE
    owner_id INT4;
    owner_group UUID;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM project_accounts)
        AND NOT EXISTS (SELECT 1 FROM engine_accounts)
        AND NOT EXISTS (SELECT 1 FROM engine_projects)
        AND NOT EXISTS (SELECT 1 FROM projects_added)
        AND NOT EXISTS (SELECT 1 FROM v_lead_limits) THEN
        RETURN;
    END IF;
    SELECT id INTO owner_id FROM users
     WHERE role = 4 AND deleted_at IS NULL AND blocked_at IS NULL
     ORDER BY id LIMIT 1;
    IF owner_id IS NULL THEN
        RAISE EXCEPTION 'account groups: engine data exists but no administrator owns a group';
    END IF;
    SELECT id INTO owner_group FROM groups
     WHERE owner_user_id = owner_id AND deleted_at IS NULL
     ORDER BY created_at, id LIMIT 1;
    IF owner_group IS NULL THEN
        owner_group := uuidv7();
        INSERT INTO groups (id, name, owner_user_id, created_by_user_id)
        VALUES (owner_group, 'Personal', owner_id, owner_id);
        INSERT INTO group_members (group_id, user_id, role, added_by_user_id)
        VALUES (owner_group, owner_id, 4, owner_id);
    END IF;

    INSERT INTO project_accounts (project, account, updated_by)
    SELECT name, 'personal', owner_id FROM (
        SELECT project AS name FROM v_lead_limits
        UNION SELECT name FROM engine_projects
        UNION SELECT name FROM projects_added
    ) registered
    ON CONFLICT (project) DO NOTHING;

    INSERT INTO account_groups (account, group_id, updated_by)
    SELECT account, owner_group, owner_id FROM (
        SELECT account FROM engine_accounts UNION SELECT account FROM project_accounts
    ) known
    ON CONFLICT (account) DO NOTHING;

    UPDATE project_accounts SET group_id = owner_group;
END
$$;

ALTER TABLE project_accounts ALTER COLUMN group_id SET NOT NULL;
ALTER TABLE project_accounts ADD CONSTRAINT project_accounts_account_group_fkey
    FOREIGN KEY (account, group_id) REFERENCES account_groups (account, group_id)
    ON DELETE CASCADE;
CREATE INDEX idx_project_accounts_group ON project_accounts (group_id);
