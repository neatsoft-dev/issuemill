-- The nightly docs job (docs/engine-docs.md): one row for each run it started and for each night it
-- found nothing to check, per project. Its newest finished check says where the next one starts.
CREATE TABLE docs_runs (
    -- The run's id (`runs.id`); a night without a run has an id of its own.
    id UUID PRIMARY KEY,
    project TEXT NOT NULL,
    -- 1 checks merged pull requests, 2 corrects what a review found, 3 reviews.
    kind INT2 NOT NULL CONSTRAINT docs_runs_kind_check CHECK (kind BETWEEN 1 AND 3),
    -- 1 running, 2 done, 3 failed.
    state INT2 NOT NULL CONSTRAINT docs_runs_state_check CHECK (state BETWEEN 1 AND 3),
    -- The commit the run's folder was copied from: `main`, or the head of the open pull request.
    tree TEXT,
    -- Pull requests merged up to this moment are covered once the row is done.
    merged_until TIMESTAMPTZ(3) NOT NULL,
    -- How many merged pull requests were left for the next run.
    rest INT4 NOT NULL DEFAULT 0,
    -- The project's open documentation pull request, when it has one.
    pull INT4,
    -- A review's verdict; NULL for the other kinds and until the review ends.
    passed BOOLEAN,
    -- What was done, or why it failed: the next run reads it.
    detail TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    CONSTRAINT docs_runs_ended_check CHECK ((state = 1) = (ended_at IS NULL))
);

-- At most one unfinished run per project.
CREATE UNIQUE INDEX docs_runs_one_running ON docs_runs (project) WHERE state = 1;
CREATE INDEX docs_runs_by_project ON docs_runs (project, created_at DESC);
