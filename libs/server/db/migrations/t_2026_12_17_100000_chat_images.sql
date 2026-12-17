-- spy4x/issuemill#1403: the image a person attaches to a chat question (docs/engine-runs.md, "Chat
-- questions"). The API keeps the stripped WebP here, not in the file store, because the chat
-- starter on the host reads Postgres only. `turn_id` is NULL until a question attaches the image;
-- the worker deletes an image still unattached after an hour.
CREATE TABLE chat_images (
    id UUID PRIMARY KEY,
    -- The uploader, the only person who may read or delete the image.
    user_id INT4 NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    turn_id UUID REFERENCES chat_turns (id) ON DELETE CASCADE,
    content_type TEXT NOT NULL,
    width INT4 NOT NULL,
    height INT4 NOT NULL,
    bytes BYTEA NOT NULL,
    created_at TIMESTAMPTZ(3) NOT NULL
);

CREATE INDEX chat_images_unattached ON chat_images (user_id, created_at) WHERE turn_id IS NULL;
