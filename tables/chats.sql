CREATE TABLE chats (
  id uuid NOT NULL,
  run_id uuid,
  user_id integer,
  created_at timestamp(3) with time zone NOT NULL,
  context smallint NOT NULL,
  CONSTRAINT chats_pkey PRIMARY KEY (id),
  CONSTRAINT chats_context_check CHECK ((((context >= 1) AND (context <= 3)) AND ((context = 3) = (run_id IS NOT NULL))))
);

ALTER TABLE chats ADD CONSTRAINT chats_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id);
ALTER TABLE chats ADD CONSTRAINT chats_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

-- Referenced by: chat_turns CONSTRAINT chat_turns_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
