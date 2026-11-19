-- spy4x/ringmaster-next#206: planning runs of a live project start (docs/engine-queue.md,
-- "Planning runs on a live project").

-- Per focus repository: the candidates the engine's last planning run was given, and when the
-- starter claimed that start. The tick reads it as the last planning input when it is newer than
-- the old engine's mirrored `planner_input:<repo>`. Not `engine_meta`: that belongs to the mirror.
-- `order_refs` is the order that run's answer gave (libs/server/engine-queue/apply-plan.ts), NULL
-- until one ended with an order.
CREATE TABLE tick_plan_inputs (
    repo TEXT PRIMARY KEY,
    refs TEXT[] NOT NULL,
    at TIMESTAMPTZ(3) NOT NULL,
    order_refs TEXT[]
);

-- 16 plan: the engine starts a planning run on a focus repository of a live project.
ALTER TABLE tick_decisions DROP CONSTRAINT tick_decisions_kind_check;
ALTER TABLE tick_decisions ADD CONSTRAINT tick_decisions_kind_check CHECK (kind BETWEEN 1 AND 16);

-- 4 plan: the dispatcher records the planning runs it starts in `runs`.
ALTER TABLE runs DROP CONSTRAINT runs_mode_check;
ALTER TABLE runs ADD CONSTRAINT runs_mode_check CHECK (mode IN (1, 2, 3, 4));
