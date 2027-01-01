-- Older passes have no breakdown because live skips were not recorded individually.
ALTER TABLE tick_passes ADD COLUMN IF NOT EXISTS skip_counts JSONB;
