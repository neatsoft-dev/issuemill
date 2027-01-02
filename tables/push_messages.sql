CREATE TABLE push_messages (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  notification_id bigint NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT push_messages_pkey PRIMARY KEY (id)
);

CREATE INDEX idx_push_messages_notification_id ON push_messages USING btree (notification_id);
CREATE INDEX idx_push_messages_user_id ON push_messages USING btree (user_id);

ALTER TABLE push_messages ADD CONSTRAINT push_messages_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE;
ALTER TABLE push_messages ADD CONSTRAINT push_messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
