-- spy4x/ringmaster-next#305: the owner's chat questions about a run or the engine's data, recorded
-- by `engine.chat.send` (docs/engine-runs.md, "Chat questions"). A read run answers each turn and
-- fills its `run_id` (spy4x/ringmaster-next#438).
CREATE TABLE chats (
    id UUID PRIMARY KEY,
    -- The run asked about; NULL for a question about the engine's data in general.
    run_id UUID REFERENCES runs (id),
    user_id INT4 REFERENCES users (id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE chat_turns (
    id UUID PRIMARY KEY,
    chat_id UUID NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    user_id INT4 REFERENCES users (id) ON DELETE SET NULL,
    asked_at TIMESTAMPTZ(3) NOT NULL,
    -- The read run that answers the turn; NULL until one starts.
    run_id UUID REFERENCES runs (id),
    CONSTRAINT chat_turns_text_check CHECK (char_length(text) BETWEEN 1 AND 4000)
);

CREATE INDEX chat_turns_by_chat ON chat_turns (chat_id, asked_at);
CREATE INDEX chat_turns_unanswered ON chat_turns (asked_at) WHERE run_id IS NULL;
