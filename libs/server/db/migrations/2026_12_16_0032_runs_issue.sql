-- spy4x/ringmaster-next#202: a run of the new engine names the issue or pull request it works on,
-- as `owner/repo#n`. GitHub numbers issues and pull requests from one sequence per repository, so
-- one column covers both. At most one lead runs on one of them at a time.

ALTER TABLE runs ADD COLUMN issue TEXT;

CREATE UNIQUE INDEX runs_one_lead_per_issue ON runs (issue)
    WHERE status = 1 AND mode = 3 AND issue IS NOT NULL;
