-- The image of a chat question (docs/engine-runs.md, "Chat questions") is looked up by its question
-- on each read of the chat and each delete of the question.
CREATE INDEX IF NOT EXISTS chat_images_by_turn ON chat_images (turn_id) WHERE turn_id IS NOT NULL;
