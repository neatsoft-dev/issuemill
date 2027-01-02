CREATE TABLE chat_turns (
  id uuid NOT NULL,
  chat_id uuid NOT NULL,
  text text NOT NULL,
  user_id integer,
  asked_at timestamp(3) with time zone NOT NULL,
  run_id uuid,
  retry_id uuid,
  CONSTRAINT chat_turns_pkey PRIMARY KEY (id),
  CONSTRAINT chat_turns_text_check CHECK (((char_length(text) >= 1) AND (char_length(text) <= 4000)))
);

CREATE INDEX chat_turns_by_chat ON chat_turns USING btree (chat_id, asked_at);
CREATE INDEX chat_turns_unanswered ON chat_turns USING btree (asked_at) WHERE run_id IS NULL;

ALTER TABLE chat_turns ADD CONSTRAINT chat_turns_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE;
ALTER TABLE chat_turns ADD CONSTRAINT chat_turns_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id);
ALTER TABLE chat_turns ADD CONSTRAINT chat_turns_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

-- Referenced by: chat_images CONSTRAINT chat_images_turn_id_fkey FOREIGN KEY (turn_id) REFERENCES chat_turns(id) ON DELETE CASCADE
