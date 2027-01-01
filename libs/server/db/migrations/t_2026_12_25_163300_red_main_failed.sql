-- The failed checks of a red main, each with the commit and link it failed
-- at, followed by name until it passes (docs/engine-queue.md, "A red main of a live project").
ALTER TABLE tick_red_mains ADD COLUMN failed JSONB NOT NULL DEFAULT '[]';
