-- Earlier passes did not record whether live work was waiting.
ALTER TABLE tick_passes ADD COLUMN IF NOT EXISTS idle_reason TEXT;
