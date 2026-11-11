-- spy4x/ringmaster#54: the new engine's own runs (docs/engine-runs.md). Not the `engine_*` tables:
-- those mirror the old engine's SQLite file, and the mirror deletes every row the file lacks.
--
-- `mode`, `status` and `kind` hold the numbers of the enums in libs/server/engine-runs/run.ts.
-- Money is in millionths of a dollar. The run id is also the Claude session id of the run.

CREATE TABLE runs (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    -- 1 read, 2 write.
    mode INT2 NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    cwd TEXT NOT NULL,
    deadline_sec INT4 NOT NULL,
    budget_micros INT8 NOT NULL,
    max_turns INT4 NOT NULL,
    allow TEXT[] NOT NULL DEFAULT '{}',
    started_at TIMESTAMPTZ(3) NOT NULL,
    ended_at TIMESTAMPTZ(3),
    -- 1 running, 2 done, 3 parked, 4 blocked, 5 waiting, 6 failed, 7 timeout, 8 budget,
    -- 9 turns, 10 stopped.
    status INT2 NOT NULL DEFAULT 1,
    -- The run's last words, at most 300 characters.
    activity TEXT,
    cost_micros INT8,
    turns INT4,
    -- The CLI's result event: the run's structured answer plus the event's `subtype`.
    result JSONB,
    -- How far into events.jsonl the engine has read, in bytes.
    events_offset INT8 NOT NULL DEFAULT 0,
    -- The cost so far at API prices, and the last calls it counted (docs/engine-runs.md).
    estimate_micros INT8 NOT NULL DEFAULT 0,
    estimate_recent JSONB NOT NULL DEFAULT '[]',
    CONSTRAINT runs_name_check CHECK (length(name) BETWEEN 1 AND 100),
    CONSTRAINT runs_mode_check CHECK (mode IN (1, 2)),
    CONSTRAINT runs_status_check CHECK (status BETWEEN 1 AND 10),
    CONSTRAINT runs_limits_check CHECK (deadline_sec > 0 AND budget_micros > 0 AND max_turns > 0),
    CONSTRAINT runs_ended_check CHECK ((status = 1) = (ended_at IS NULL))
);

CREATE INDEX runs_running ON runs (started_at) WHERE status = 1;
CREATE INDEX runs_by_start ON runs (started_at DESC);

CREATE TABLE run_events (
    id UUID PRIMARY KEY,
    run_id UUID NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    at TIMESTAMPTZ(3) NOT NULL,
    -- 1 start, 2 error, 3 tool, 4 stop request, 5 stop, 6 end.
    kind INT2 NOT NULL,
    detail TEXT NOT NULL,
    CONSTRAINT run_events_kind_check CHECK (kind BETWEEN 1 AND 6)
);

CREATE INDEX run_events_by_run ON run_events (run_id, kind, id);
