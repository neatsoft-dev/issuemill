-- spy4x/issuemill#799: the owner's live projects list the checks their Woodpecker CI reports, so
-- a gate-passed head with no checks waits for a lost webhook and gets it redelivered, as before
-- spy4x/issuemill#644 (libs/server/engine-queue/merge-green.ts, docs/engine-queue.md "Required
-- checks"). Only a row that lists no check and does not allow merging without CI changes, so a
-- rule the owner set stays; no row is added, so a fresh database stays as it is.
UPDATE queue_projects SET
    required_checks = CASE
        WHEN project IN ('financy', 'seed')
            THEN ARRAY['ci/woodpecker/pr/ci', 'ci/woodpecker/pr/ci-browser']
        ELSE ARRAY['ci/woodpecker/pr/woodpecker']
    END,
    updated_at = now()
WHERE project IN (
        'financy', 'seed',
        'antonshubin.com', 'caldav-mcp', 'dotfiles', 'preact-components', 'ringmaster-prototype',
        'rostok', 'ts-libs'
    )
    AND required_checks = '{}'
    AND merge_without_ci = FALSE;
