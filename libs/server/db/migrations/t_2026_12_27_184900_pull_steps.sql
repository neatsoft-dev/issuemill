-- spy4x/issuemill#2586: what a merge pass knew of each pull request, what merge on green did and what
-- the one decision function answers (docs/engine-queue.md, "One decision per pull request"). Equal
-- passes in a row are one row, `at` to `last_at`. Rows no pass repeated for 21 days are deleted.
CREATE TABLE IF NOT EXISTS pull_steps (
    id UUID PRIMARY KEY,
    -- `owner/repo#n`.
    pr TEXT NOT NULL,
    -- The commit its gate passed on.
    head TEXT NOT NULL,
    -- `PullFacts` of next-step.ts: states and counts only.
    facts JSONB NOT NULL,
    -- What `nextStep` answered: `Step`, and for a wait `WaitFor`.
    next_step INT2 NOT NULL,
    next_wait INT2,
    -- What merge on green did, in the same terms; NULL when its line names no known step.
    did_step INT2,
    did_wait INT2,
    at TIMESTAMPTZ(3) NOT NULL,
    last_at TIMESTAMPTZ(3) NOT NULL,
    passes INT4 NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS pull_steps_newest ON pull_steps (pr, last_at DESC, id DESC);
