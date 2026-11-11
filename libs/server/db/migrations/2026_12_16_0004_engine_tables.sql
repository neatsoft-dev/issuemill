-- spy4x/ringmaster#49: the old engine's state, mirrored one way from its SQLite file
-- (docs/engine-mirror.md). Every table is prefixed `engine_` and keeps the old table's keys,
-- columns and constraints; only the types change (ISO text to TIMESTAMPTZ, JSON text to JSONB,
-- 0/1 to BOOLEAN, the run's dollar budget to whole micro-dollars). `events` and `load_holds` have
-- no key in SQLite, so their rows are keyed by the SQLite rowid (`source_rowid`).
--
-- No foreign keys between these tables: the mirror deletes and upserts one table after another,
-- and the old file does not enforce its own references (`events.run_id`), so a key here could
-- refuse a row the source holds.

CREATE TABLE engine_runs (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    mode INT4 NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    cwd TEXT NOT NULL,
    parent UUID,
    issue TEXT,
    deadline_sec INT4 NOT NULL,
    -- The old `budget_usd REAL`, in millionths of a dollar.
    budget_micros INT8 NOT NULL,
    max_turns INT4 NOT NULL,
    allow JSONB NOT NULL,
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    status TEXT NOT NULL,
    activity TEXT,
    cost_micros INT8,
    turns INT4,
    result JSONB,
    events_offset INT8 NOT NULL DEFAULT 0,
    project TEXT
);

CREATE TABLE engine_events (
    source_rowid INT8 PRIMARY KEY,
    run_id UUID NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL
);

CREATE INDEX engine_events_by_run ON engine_events (run_id, at);

CREATE TABLE engine_queue (
    issue TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    source TEXT NOT NULL,
    rank INT4 NOT NULL,
    status TEXT NOT NULL,
    reason TEXT,
    attempts INT4 NOT NULL DEFAULT 0,
    lease_until TIMESTAMPTZ(3),
    run_id UUID,
    planned_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL,
    handoff TEXT,
    waits_on JSONB,
    exclusive BOOLEAN NOT NULL DEFAULT FALSE,
    merges JSONB
);

CREATE TABLE engine_projects (
    name TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    added_at TIMESTAMPTZ(3) NOT NULL,
    position INT4 NOT NULL
);

CREATE TABLE engine_project_limits (
    project TEXT PRIMARY KEY,
    max_leads INT4 NOT NULL CHECK (max_leads >= 0),
    updated_at TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE engine_limit_changes (
    id UUID PRIMARY KEY,
    project TEXT NOT NULL,
    old INT4 NOT NULL,
    new INT4 NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL
);

-- `old` and `new` are the daily budget in whole dollars, integers in the old file too.
CREATE TABLE engine_budget_changes (
    id UUID PRIMARY KEY,
    old INT4 NOT NULL,
    new INT4 NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE engine_load_holds (
    source_rowid INT8 PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    load FLOAT8 NOT NULL,
    cpus INT4 NOT NULL
);

CREATE TABLE engine_waiting (
    project TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    reason TEXT NOT NULL,
    author TEXT NOT NULL,
    since TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (project, url)
);

CREATE TABLE engine_waiting_checks (
    repo TEXT PRIMARY KEY,
    checked_at TIMESTAMPTZ(3) NOT NULL,
    error TEXT
);

-- The unique triple is checked at commit, so one mirror run may move a question from one row to
-- another.
CREATE TABLE engine_asks (
    id UUID PRIMARY KEY,
    project TEXT NOT NULL,
    issue TEXT,
    run_id UUID,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    question TEXT NOT NULL,
    options JSONB NOT NULL DEFAULT '[]',
    context TEXT NOT NULL DEFAULT '',
    url TEXT,
    created_at TIMESTAMPTZ(3) NOT NULL,
    answer TEXT,
    answered_at TIMESTAMPTZ(3),
    closed_at TIMESTAMPTZ(3),
    commented_at TIMESTAMPTZ(3),
    CONSTRAINT engine_asks_source_kind_question_key UNIQUE (source, kind, question)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX engine_asks_open ON engine_asks (closed_at, created_at);

CREATE TABLE engine_issue_links (
    from_issue TEXT NOT NULL,
    to_issue TEXT NOT NULL,
    kind TEXT NOT NULL,
    open BOOLEAN,
    seen_at TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (from_issue, to_issue, kind)
);

CREATE TABLE engine_lessons (
    id UUID PRIMARY KEY,
    run_id UUID,
    at TIMESTAMPTZ(3) NOT NULL,
    kind TEXT NOT NULL,
    minutes FLOAT8,
    tokens INT8,
    detail TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    closed_reason TEXT
);

CREATE TABLE engine_pushes (
    id UUID PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    run_id UUID
);

CREATE TABLE engine_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
