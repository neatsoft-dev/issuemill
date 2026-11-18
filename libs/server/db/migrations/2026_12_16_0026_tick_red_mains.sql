-- spy4x/ringmaster#450: the shadow tick records the merges a red main holds, and one fix-issue and
-- one alert decision per red streak (docs/engine-queue.md, "One pass"). `tick_red_mains` is its own
-- record of the streaks it has decided; `engine_red_mains` stays the mirror's copy of the old
-- engine's. Seeded from the mirror, so a streak already running at deploy records no new decision.

ALTER TABLE tick_decisions DROP CONSTRAINT tick_decisions_kind_check;
ALTER TABLE tick_decisions ADD CONSTRAINT tick_decisions_kind_check CHECK (kind BETWEEN 1 AND 10);

CREATE TABLE tick_red_mains (
    repo TEXT PRIMARY KEY,
    pipeline INT4 NOT NULL,
    -- The streak's fix issue, `owner/repo#n`; NULL until the mirror shows one.
    issue TEXT
);

INSERT INTO tick_red_mains (repo, pipeline, issue)
SELECT repo, pipeline, issue FROM engine_red_mains;
