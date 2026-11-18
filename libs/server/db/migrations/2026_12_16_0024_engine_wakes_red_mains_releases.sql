-- spy4x/ringmaster#447: the old engine's queue gained pipeline watches and two merge holds, and its
-- file gained the red default branches and the releases in code. Mirrored one way from its SQLite
-- file (docs/engine-mirror.md). No foreign keys, as in 0004.

ALTER TABLE engine_queue ADD COLUMN watches JSONB;
ALTER TABLE engine_queue ADD COLUMN merge_after BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE engine_queue ADD COLUMN merge_stopped BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE engine_red_mains (
    repo TEXT PRIMARY KEY,
    pipeline INT4 NOT NULL,
    issue TEXT,
    alerted BOOLEAN NOT NULL DEFAULT FALSE
);

-- The unique source is checked at commit, so one mirror run may move a source from one row to
-- another.
CREATE TABLE engine_releases (
    id INT4 PRIMARY KEY,
    source TEXT NOT NULL,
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
    joined_to INT4,
    created_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT engine_releases_source_key UNIQUE (source) DEFERRABLE INITIALLY DEFERRED
);
