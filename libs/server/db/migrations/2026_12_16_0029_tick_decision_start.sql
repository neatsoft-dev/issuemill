-- spy4x/ringmaster-next#196: the tick records `start`, a lead run it starts on a project off shadow
-- mode (docs/engine-queue.md, "One pass").

ALTER TABLE tick_decisions DROP CONSTRAINT tick_decisions_kind_check;
ALTER TABLE tick_decisions ADD CONSTRAINT tick_decisions_kind_check CHECK (kind BETWEEN 1 AND 14);
