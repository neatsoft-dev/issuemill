-- When a decision's push is next tried (docs/engine-asks.md, "The push"). NULL means no push is
-- owed: every row that exists already, every other kind, and a decision whose push went out.
ALTER TABLE asks ADD COLUMN IF NOT EXISTS push_due_at TIMESTAMPTZ(3);
