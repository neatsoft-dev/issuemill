-- Generation tracking so a controller check started before a newer save or retry cannot confirm
-- the new request (docs/engine-runs.md, "Shared CPU budget").
ALTER TABLE engine_workstation_cpu
    ADD COLUMN generation BIGINT NOT NULL DEFAULT 0 CHECK (generation >= 0);

ALTER TABLE engine_workstation_cpu_status
    ADD COLUMN observed_generation BIGINT NOT NULL DEFAULT 0 CHECK (observed_generation >= 0);
