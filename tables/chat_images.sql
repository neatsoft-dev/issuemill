CREATE TABLE chat_images (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  turn_id uuid,
  content_type text NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  bytes bytea NOT NULL,
  created_at timestamp(3) with time zone NOT NULL,
  CONSTRAINT chat_images_pkey PRIMARY KEY (id)
);

CREATE INDEX chat_images_by_turn ON chat_images USING btree (turn_id) WHERE turn_id IS NOT NULL;
CREATE INDEX chat_images_unattached ON chat_images USING btree (user_id, created_at) WHERE turn_id IS NULL;

ALTER TABLE chat_images ADD CONSTRAINT chat_images_turn_id_fkey FOREIGN KEY (turn_id) REFERENCES chat_turns(id) ON DELETE CASCADE;
ALTER TABLE chat_images ADD CONSTRAINT chat_images_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
