-- spy4x/ringmaster#647: the trusted login is a setting (ENGINE_OWNER), so a registered project's
-- repository is `<owner>/<name>` for any one owner, not a login written into the schema. The
-- check keeps the repository's name equal to the project's and its owner a single path part.
ALTER TABLE projects_added DROP CONSTRAINT projects_added_repo_check;
ALTER TABLE projects_added ADD CONSTRAINT projects_added_repo_check
    CHECK (repo ~ '^[A-Za-z0-9-]+/[^/]+$' AND repo = split_part(repo, '/', 1) || '/' || name);
