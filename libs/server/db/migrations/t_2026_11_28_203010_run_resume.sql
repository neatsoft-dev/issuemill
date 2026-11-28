-- spy4x/ringmaster#438: a chat follow-up's read run continues the Claude session of the chat's
-- newest earlier answer (docs/engine-runs.md, "Chat questions"). It runs with
-- `claude --resume <resume_id> --fork-session --session-id <id>`, so its own id stays its session's.
ALTER TABLE runs ADD COLUMN resume_id UUID REFERENCES runs (id);
