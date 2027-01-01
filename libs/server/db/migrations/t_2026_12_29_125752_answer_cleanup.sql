-- Keep the original issue even if the mirrored ask disappears before label removal.
ALTER TABLE ask_answers ADD COLUMN IF NOT EXISTS pending_decision_issue TEXT;
