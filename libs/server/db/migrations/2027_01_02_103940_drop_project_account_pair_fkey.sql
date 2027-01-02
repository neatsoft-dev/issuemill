-- Projects and accounts move independently between groups: drop only the paired foreign key,
-- keeping the cascading group key, group index, nullable account column and account_groups unique pair.
ALTER TABLE project_accounts DROP CONSTRAINT IF EXISTS project_accounts_account_group_fkey;
