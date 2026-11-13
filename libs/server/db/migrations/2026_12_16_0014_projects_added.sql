-- spy4x/ringmaster#198: "Add project" in this instance (docs/engine-projects.md). The old engine's
-- registry stays mirrored into `engine_projects`, which the mirror overwrites, so a project added
-- here goes into a table of its own. Lead limits stay in `engine_project_limits`: a project added
-- here has none, which is lead limit 0, so the lead plans nothing there.

CREATE TABLE projects_added (
    -- The folder under the code root and the repository's name: `financy` for `spy4x/financy`.
    name TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    -- The id of the account that added it. No foreign key, like every engine table, so the engine
    -- tables stand alone; the audit row keeps who and when too.
    added_by INT4,
    added_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    CONSTRAINT projects_added_repo_check CHECK (repo = 'spy4x/' || name)
);

-- The checkouts the mirror saw on the host in its last pass (docs/engine-mirror.md): each folder
-- `<root>/<name>` whose `.git/config` has a remote for `spy4x/<name>`. The API cannot see the
-- host's folders, so "Add project" refuses a name with no row here.
CREATE TABLE engine_checkouts (
    name TEXT PRIMARY KEY,
    seen_at TIMESTAMPTZ(3) NOT NULL
);
