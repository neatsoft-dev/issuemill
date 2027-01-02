-- The machine a run belongs to; NULL is the engine's own host.
ALTER TABLE runs ADD COLUMN worker_node UUID;
