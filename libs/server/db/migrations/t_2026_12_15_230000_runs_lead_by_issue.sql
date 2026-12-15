-- spy4x/issuemill#955: each run's settle (libs/server/engine-queue/settle.ts) reads the newest
-- earlier lead run on its issue by `lower(issue)`. Without this index Postgres walks every run by
-- `runs_by_start` and filters them; this one reads only that issue's lead runs.
CREATE INDEX IF NOT EXISTS runs_lead_by_issue ON runs (lower(issue), started_at DESC) WHERE mode = 3;
