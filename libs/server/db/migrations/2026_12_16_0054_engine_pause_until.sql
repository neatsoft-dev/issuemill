-- spy4x/ringmaster-next#324: the new engine's own pause may end at a time (docs/engine-pause.md,
-- "A pause until a time"). A pass whose clock is past `until` reads no pause; nothing deletes the
-- row. NULL is a pause with no end, as every pause before this.
ALTER TABLE engine_pause ADD COLUMN until TIMESTAMPTZ(3);
