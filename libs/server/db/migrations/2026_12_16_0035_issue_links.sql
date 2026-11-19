-- spy4x/ringmaster-next#205: what a live run writes through `engine:agent-run` (docs/engine-runs.md).

-- A run's own progress note.
ALTER TABLE run_events DROP CONSTRAINT run_events_kind_check;
ALTER TABLE run_events ADD CONSTRAINT run_events_kind_check CHECK (kind BETWEEN 1 AND 10);

-- The links between issues the new engine made on GitHub, apart from the mirror's
-- engine_issue_links. GitHub ignores letter case in a repository's name, so the index does too.
CREATE TABLE issue_links (
    from_issue TEXT NOT NULL,
    to_issue TEXT NOT NULL,
    kind TEXT NOT NULL,
    open BOOLEAN NOT NULL,
    title TEXT,
    at TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT issue_links_kind_check CHECK (kind IN ('blocked_by'))
);

CREATE UNIQUE INDEX issue_links_one_per_pair ON issue_links (lower(from_issue), lower(to_issue), kind);
