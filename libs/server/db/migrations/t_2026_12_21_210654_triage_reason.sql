-- The recovery sweep records why it hid a request, and what it waits on (docs/engine-asks.md).
ALTER TABLE waiting_triage ADD COLUMN IF NOT EXISTS reason TEXT NOT NULL DEFAULT '';
-- The URL of the manual issue a repeated request is hidden behind.
ALTER TABLE waiting_triage ADD COLUMN IF NOT EXISTS prerequisite TEXT;
ALTER TABLE waiting_triage DROP CONSTRAINT IF EXISTS waiting_triage_disposition_check;
ALTER TABLE waiting_triage ADD CONSTRAINT waiting_triage_disposition_check
    CHECK (disposition IN ('agent', 'repeated', 'deferred', 'completed'));
