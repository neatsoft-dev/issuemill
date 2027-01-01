-- The repository's current `owner/name` as GitHub last answered it for `repo_id`; NULL until read.
ALTER TABLE queue_projects ADD COLUMN repo_name TEXT;
