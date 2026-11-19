-- 4 chain ended: a parked run whose chain holds the most continuations stays parked (`detail` is
-- why). The parked run may also be a `runs` row the new engine started to continue another.
ALTER TABLE tick_parked_events DROP CONSTRAINT tick_parked_events_kind_check;
ALTER TABLE tick_parked_events ADD CONSTRAINT tick_parked_events_kind_check
    CHECK (kind BETWEEN 1 AND 4);
