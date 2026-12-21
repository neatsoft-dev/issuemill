-- spy4x/issuemill#1372: each tick pass stores the CI backlog it read, so a retro can see when the
-- queue built up and which repository fed it (docs/engine-queue.md, "What a pass writes").
ALTER TABLE tick_passes
    -- Woodpecker's pending workflows less the superseded ones, as the load hold read them. NULL
    -- when the pass did not read the backlog or the read failed.
    ADD COLUMN IF NOT EXISTS ci_pending INTEGER,
    -- The same read split by repository, `{"owner/repo": n}`, repositories with none left left out.
    -- NULL when ci_pending is, or when the queue answer had no pending list (`{}` for an empty
    -- one). It can sum to less than ci_pending: the list may be shorter than the count.
    ADD COLUMN IF NOT EXISTS ci_pending_by_repo JSONB;
