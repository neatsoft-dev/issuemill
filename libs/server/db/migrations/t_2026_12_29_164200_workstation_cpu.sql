-- One policy for all groups. The engine may record an applied budget before the first edit.
CREATE TABLE engine_workstation_cpu (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    selection TEXT NOT NULL DEFAULT 'automatic' CHECK (selection IN ('automatic', 'focus', 'normal', 'away')),
    focus FLOAT8 NOT NULL DEFAULT 100 CHECK (focus > 0 AND focus <= 100),
    normal FLOAT8 NOT NULL DEFAULT 100 CHECK (normal > 0 AND normal <= 100),
    away FLOAT8 NOT NULL DEFAULT 100 CHECK (away > 0 AND away <= 100),
    last_percent FLOAT8 CHECK (last_percent > 0 AND last_percent <= 100),
    updated_by INT4,
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
