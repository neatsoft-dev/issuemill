-- spy4x/issuemill#910: when each red streak began, so the daily digest names a red main that has
-- held merges for hours (docs/engine-report.md). A row's insert opens its streak; the shadow tick
-- resets it when the streak moves to a new pipeline.

-- The rows there at deploy get the deploy time, since their real start is unknown: the digest names
-- them 3 hours after the deploy at the earliest.
ALTER TABLE tick_red_mains ADD COLUMN since TIMESTAMPTZ(3) NOT NULL DEFAULT now();
