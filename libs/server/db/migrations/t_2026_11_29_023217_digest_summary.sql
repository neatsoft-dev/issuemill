-- spy4x/ringmaster#341: the few sentences a cheap model writes on top of each digest
-- (docs/engine-report.md, "The summary"); NULL when the call failed, timed out or answered nothing
-- usable, and on every digest stored before.
ALTER TABLE digests ADD COLUMN summary TEXT;
