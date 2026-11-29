-- spy4x/ringmaster#335: a recorded release retries a stop a retry can fix, up to three times per
-- stage, then fails and goes to a lead (docs/engine-queue.md, "A stopped release"). `attempts`
-- counts the retryable stops of the row's current stage; every save that moves it to the next
-- stage sets it back to 0. A row recorded before this column starts at 0, so a stop it saved
-- before counts none.
ALTER TABLE queue_releases ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
