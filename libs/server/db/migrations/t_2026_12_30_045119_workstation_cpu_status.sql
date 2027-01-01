-- What the dispatcher's last check of the shared CPU budget found (docs/engine-runs.md, "Shared CPU
-- budget"). One row at most.
CREATE TABLE engine_workstation_cpu_status (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    mode TEXT CHECK (mode IN ('focus', 'normal', 'away')),
    reason TEXT NOT NULL CHECK (reason IN
      ('unconfigured', 'manual', 'unlocked', 'locked', 'logged-out', 'unreadable', 'paused')),
    online_cpus INT4 CHECK (online_cpus > 0),
    target_percent FLOAT8 CHECK (target_percent > 0 AND target_percent <= 100),
    actual_cpus FLOAT8 CHECK (actual_cpus >= 0),
    error TEXT,
    checked_at TIMESTAMPTZ(3) NOT NULL
);
