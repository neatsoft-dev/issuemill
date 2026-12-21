-- The history of red mains (docs/engine-queue.md, "A red main of a live project"): one row per
-- streak of a repository. `issue` is the streak's fix issue, `owner/repo#n`, NULL while there is
-- none; `pipeline` is the first red pipeline; `ended_at` is NULL while main is still red.
CREATE TABLE red_main_streaks (
    repo TEXT NOT NULL,
    pipeline INT4 NOT NULL,
    issue TEXT,
    started_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    ended_at TIMESTAMPTZ(3),
    PRIMARY KEY (repo, started_at)
);

-- At most one open streak per repository.
CREATE UNIQUE INDEX red_main_streaks_one_open ON red_main_streaks (repo) WHERE ended_at IS NULL;

INSERT INTO red_main_streaks (repo, pipeline, issue, started_at)
SELECT repo, pipeline, issue, since FROM tick_red_mains
ON CONFLICT DO NOTHING;

ALTER TABLE tick_red_mains DROP COLUMN IF EXISTS pushed;
