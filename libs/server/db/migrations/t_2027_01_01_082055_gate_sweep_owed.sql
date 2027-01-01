-- The repositories whose own gate search is due (docs/queue-tables.md, `gate_sweep`).
ALTER TABLE gate_sweep ADD COLUMN IF NOT EXISTS owed TEXT[] NOT NULL DEFAULT '{}';
