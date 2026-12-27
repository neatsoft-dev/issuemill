-- Only a reservation whose launch has not answered carries its intended run id.
-- Legacy claims and permanent refusals stay closed.
ALTER TABLE tick_parked_events ADD COLUMN pending_run_id UUID;
ALTER TABLE recovery_claims ADD COLUMN pending_run_id UUID;
CREATE INDEX tick_parked_pending ON tick_parked_events (pending_run_id) WHERE pending_run_id IS NOT NULL;
CREATE INDEX recovery_pending ON recovery_claims (pending_run_id) WHERE pending_run_id IS NOT NULL;
