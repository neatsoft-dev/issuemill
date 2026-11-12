-- spy4x/ringmaster#191: what waits on the owner on GitHub (docs/engine-waiting.md), the old
-- engine's `waiting` and `waiting_checks` tables. The tick reads each repository at most every
-- 10 minutes and mirrors these rows into `asks`.

-- One row per open issue or pull request that waits on the owner.
CREATE TABLE waiting (
    -- The repository's name, `seed` for `spy4x/seed`.
    project TEXT NOT NULL,
    -- manual, question, gate-failed, no-green-check or outside.
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    -- The line the card shows: what the owner has to do.
    reason TEXT NOT NULL,
    -- The GitHub login that opened it.
    author TEXT NOT NULL,
    -- Since when it waits: the label's last update, the failed gate's comment or the open time.
    since TIMESTAMPTZ(3) NOT NULL,
    PRIMARY KEY (project, url),
    CONSTRAINT waiting_kind_check
        CHECK (kind IN ('manual', 'question', 'gate-failed', 'no-green-check', 'outside'))
);

-- One row per repository read: when, and why the last read failed (NULL when it did not).
CREATE TABLE waiting_checks (
    -- `owner/repo`.
    repo TEXT PRIMARY KEY,
    checked_at TIMESTAMPTZ(3) NOT NULL,
    error TEXT
);
