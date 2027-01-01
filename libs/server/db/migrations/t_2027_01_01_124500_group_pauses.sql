-- The owner's pause of one group (docs/engine-pause.md, "Pause a group"): no run of its projects or
-- accounts starts before `until`, or before it is resumed when `until` is NULL.
CREATE TABLE IF NOT EXISTS engine_group_pauses (
    group_id UUID PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason <> ''),
    until TIMESTAMPTZ(3),
    updated_by INT4 NOT NULL,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
