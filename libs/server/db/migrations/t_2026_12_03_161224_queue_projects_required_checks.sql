-- spy4x/ringmaster#644: merge on green works with any CI that reports to GitHub. Per project, the
-- checks a pull request's head must have green by name (a check run's name or a status's context),
-- and whether a head with no checks may merge because the project has no CI
-- (libs/server/engine-queue/merge-green.ts, docs/engine-queue.md "Merge on green").
ALTER TABLE queue_projects
    ADD COLUMN required_checks TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN merge_without_ci BOOLEAN NOT NULL DEFAULT FALSE;

-- This repository keeps the two Woodpecker checks the code listed until now, because GitHub has
-- no branch protection here to require them. A new row stays in shadow mode, as no row is.
INSERT INTO queue_projects (project, updated_at, required_checks)
VALUES ('ringmaster', now(), ARRAY['ci/woodpecker/pr/ci', 'ci/woodpecker/pr/ci-browser'])
ON CONFLICT (project) DO UPDATE SET required_checks = EXCLUDED.required_checks;
