-- spy4x/ringmaster#298: a planning run records its `related` relations too, so the next plan's
-- brief lists them and the run does not propose them again (docs/engine-queue.md).
ALTER TABLE issue_links DROP CONSTRAINT issue_links_kind_check;
ALTER TABLE issue_links ADD CONSTRAINT issue_links_kind_check CHECK (kind IN ('blocked_by', 'related'));
