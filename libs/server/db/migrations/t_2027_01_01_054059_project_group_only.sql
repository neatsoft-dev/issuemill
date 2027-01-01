-- A project may belong to a group without an account of its own: the engine places its runs by the
-- group alone. The pair key to account_groups is not checked while account is NULL, so the group
-- gets a key of its own.
ALTER TABLE project_accounts ALTER COLUMN account DROP NOT NULL;

ALTER TABLE project_accounts
    ADD CONSTRAINT project_accounts_group_id_fkey FOREIGN KEY (group_id)
        REFERENCES groups (id) ON DELETE CASCADE;
