-- spy4x/issuemill#1223: a run's stream is read in batches, each maybe in another process. What the
-- reader carries between batches (Antigravity's model, Codex's last message) is saved with the
-- read's offset, so a later batch prices and classifies as one read of the whole stream would.
ALTER TABLE runs ADD COLUMN stream_state JSONB;
