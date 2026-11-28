-- spy4x/ringmaster-next#273: the new engine records a release when a merged PR asks for one, as the
-- old engine's `releases` table did (docs/engine-queue.md, "Merges that landed"). Not the mirror's
-- `engine_releases`, nor `tick_release_steps`.

-- One row per merged PR that asked for a release. `source` is that PR (`owner/repo#n`), so
-- recording it twice keeps one row. `issue` is the queue item, `recipe` the repository's
-- `.ringmaster/release.json` as read at the merge, `after` the merge entry's step after it.
-- `version`, `pr`, `head`, `bump`, `merge_commit`, `tag`, `pipeline`, `since`, `error` and
-- `joined_to` (the id of the release that ships this row's change) are filled by the steps that
-- cut the release. `stage` starts `queued`; `done`, `failed` and `resolved` end it.
CREATE TABLE queue_releases (
    id UUID PRIMARY KEY,
    source TEXT NOT NULL UNIQUE,
    repo TEXT NOT NULL,
    issue TEXT NOT NULL,
    level TEXT NOT NULL,
    recipe JSONB NOT NULL,
    version TEXT,
    stage TEXT NOT NULL,
    pr TEXT,
    head TEXT,
    bump JSONB,
    merge_commit TEXT,
    tag TEXT,
    pipeline TEXT,
    since TIMESTAMPTZ(3),
    after TEXT,
    error TEXT,
    joined_to UUID,
    created_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL
);
