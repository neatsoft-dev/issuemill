-- spy4x/ringmaster-next#270: the tick posts each live answer once as a comment on its issue
-- (docs/engine-queue.md, "Answers posted on GitHub"). NULL until it is posted, or until the tick
-- decides it is never posted (an outsider's issue, an `outside` ask); Undo refuses an answer once
-- this is set, because the comment is public by then.

ALTER TABLE ask_answers ADD COLUMN commented_at TIMESTAMPTZ(3);
