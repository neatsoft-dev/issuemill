-- An emergency start holds its slot until the run ends, even if main has gone green.
ALTER TABLE runs ADD COLUMN red_fix BOOLEAN NOT NULL DEFAULT false;

-- Two dispatchers may both have seen a free slot before either started its run.
CREATE UNIQUE INDEX runs_one_red_fix ON runs (red_fix) WHERE red_fix AND status = 1;
