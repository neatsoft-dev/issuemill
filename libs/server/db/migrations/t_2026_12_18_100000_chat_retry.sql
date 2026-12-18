-- spy4x/issuemill#1410: `engine.chat.retry` answers a turn again (docs/engine-runs.md, "Chat
-- questions"). The answering run's id is the turn's id; a retry sets `retry_id` to the id its new
-- run takes, and clears `run_id` until the chat starter links that run.
ALTER TABLE chat_turns ADD COLUMN retry_id UUID;
