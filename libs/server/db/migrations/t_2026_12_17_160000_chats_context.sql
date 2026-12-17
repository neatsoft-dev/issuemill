-- spy4x/issuemill#1401: a chat knows what its context says (docs/engine-runs.md, "Chat questions").
-- 1 none, 2 recent runs, 3 one run. A chat from before knows what it did: a run's row when it has
-- a run, else the recent runs.
ALTER TABLE chats ADD COLUMN context INT2;
UPDATE chats SET context = CASE WHEN run_id IS NULL THEN 2 ELSE 3 END;
ALTER TABLE chats ALTER COLUMN context SET NOT NULL;
ALTER TABLE chats ADD CONSTRAINT chats_context_check
    CHECK (context BETWEEN 1 AND 3 AND (context = 3) = (run_id IS NOT NULL));
