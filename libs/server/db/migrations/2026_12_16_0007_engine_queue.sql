-- spy4x/ringmaster#55: the new engine's queue and the decisions of its tick, in shadow mode
-- (docs/engine-queue.md). Not the `engine_*` tables: those mirror the old engine's SQLite file,
-- and the mirror deletes every row the file lacks.
--
-- `status` and `kind` hold the numbers of the enums in libs/server/engine-queue/queue.ts.

CREATE TABLE queue_items (
    id UUID PRIMARY KEY,
    -- `owner/repo#n`.
    issue TEXT NOT NULL UNIQUE,
    -- The repository's name, `seed` for `spy4x/seed#3`: the project whose lead limit applies.
    project TEXT NOT NULL,
    title TEXT NOT NULL,
    -- What put it in the queue: `p1`, `p1-tooling`, `tooling`, `milestone:<title>`, `backlog` or
    -- `unblock:<owner/repo#n>` (an issue that item waits on, taken first).
    source TEXT NOT NULL,
    -- Lowest first; 0 for an unblock item.
    rank INT4 NOT NULL,
    -- 1 queued, 2 waiting, 3 dropped.
    status INT2 NOT NULL DEFAULT 1,
    reason TEXT,
    -- The issues a waiting item waits on, `owner/repo#n` each; empty in every other status.
    waits_on TEXT[] NOT NULL DEFAULT '{}',
    -- The issue has the `exclusive` label: it runs alone in its project (spy4x/ringmaster#45).
    exclusive BOOLEAN NOT NULL DEFAULT FALSE,
    planned_at TIMESTAMPTZ(3) NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT queue_items_issue_check CHECK (issue ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+$'),
    CONSTRAINT queue_items_status_check CHECK (status BETWEEN 1 AND 3),
    CONSTRAINT queue_items_rank_check CHECK (rank >= 0)
);

CREATE INDEX queue_items_by_rank ON queue_items (status, rank, issue);

-- One row per decision of a tick: what it would start, skipped, found waiting or dropped, or why
-- it stopped.
CREATE TABLE tick_decisions (
    id UUID PRIMARY KEY,
    -- Every row of one tick shares it.
    tick_id UUID NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    -- NULL for a stop that holds every project.
    project TEXT,
    issue TEXT,
    -- 1 would_start, 2 skipped, 3 waiting, 4 dropped, 5 stopped.
    kind INT2 NOT NULL,
    reason TEXT NOT NULL,
    rank INT4,
    -- The issues a `waiting` decision waits on.
    waits_on TEXT[] NOT NULL DEFAULT '{}',
    CONSTRAINT tick_decisions_kind_check CHECK (kind BETWEEN 1 AND 5)
);

CREATE INDEX tick_decisions_by_tick ON tick_decisions (tick_id, id);
CREATE INDEX tick_decisions_by_at ON tick_decisions (at DESC);

-- Per project: whether its tick only records what it would start. A project without a row is in
-- shadow mode. Off starts nothing either until the handover (spy4x/ringmaster#60).
CREATE TABLE queue_projects (
    project TEXT PRIMARY KEY,
    shadow BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ(3) NOT NULL
);

-- The last plan of the queue: what it was made from, as the old engine's hashes, and when. The tick
-- plans again only when one of them changed, the queue has no queued item or the plan is 7 days
-- old (libs/server/engine-queue/plan.ts, `replanReason`). One row, or none before the first plan.
CREATE TABLE queue_plan (
    id INT2 PRIMARY KEY DEFAULT 1,
    -- The focus repositories, in order.
    focus_hash TEXT NOT NULL,
    -- Each focus repository's current milestone and its open issues.
    milestone_hash TEXT NOT NULL,
    -- The p1-critical, p1-tooling and p2-high tooling candidates.
    urgent_hash TEXT NOT NULL,
    planned_at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT queue_plan_one_row CHECK (id = 1)
);
