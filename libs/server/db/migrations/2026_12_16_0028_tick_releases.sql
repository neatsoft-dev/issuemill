-- spy4x/ringmaster#451: the shadow tick records the releases the old engine would hold, and one
-- decision per release and stage (docs/engine-queue.md, "One pass"). `tick_release_steps` is its own
-- record of the stages it has decided; `engine_releases` stays the mirror's copy of the old engine's.
-- Seeded from the mirror, so a deploy records no step for a release that already reached its stage.

ALTER TABLE tick_decisions DROP CONSTRAINT tick_decisions_kind_check;
ALTER TABLE tick_decisions ADD CONSTRAINT tick_decisions_kind_check CHECK (kind BETWEEN 1 AND 13);

CREATE TABLE tick_release_steps (
    release_id INT4 NOT NULL,
    stage TEXT NOT NULL,
    PRIMARY KEY (release_id, stage)
);

INSERT INTO tick_release_steps (release_id, stage)
SELECT id, stage FROM engine_releases;
