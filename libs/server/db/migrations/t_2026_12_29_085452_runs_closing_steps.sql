-- spy4x/issuemill#2378: an ended run's closing steps still to be carried out (`ClosingStep`,
-- `libs/server/engine-runs/closing.ts`), written by the transaction that closes it. Empty by
-- default, so a run that ended before this column owes nothing.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS closing_steps INT2[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS runs_closing_due ON runs (ended_at) WHERE closing_steps <> '{}';
