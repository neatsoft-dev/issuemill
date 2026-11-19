-- spy4x/ringmaster-next#263: the dispatcher reads main of each live project from GitHub and keeps
-- its red streak in `tick_red_mains` (docs/engine-queue.md, "A red main of a live project"). The
-- streak's one urgent push is recorded here, so a crash or a failed push sends it once more at
-- most. A row the shadow tick wrote, or one there before this migration, counts as pushed: the old
-- engine alerted its streak. The dispatcher claims a new row with `pushed = false`.

ALTER TABLE tick_red_mains ADD COLUMN pushed BOOLEAN NOT NULL DEFAULT true;
