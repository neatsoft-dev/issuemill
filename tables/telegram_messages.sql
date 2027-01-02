CREATE TABLE telegram_messages (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  notification_id bigint NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT telegram_messages_pkey PRIMARY KEY (id)
);

CREATE INDEX idx_telegram_messages_notification_id ON telegram_messages USING btree (notification_id);
CREATE INDEX idx_telegram_messages_user_id ON telegram_messages USING btree (user_id);

ALTER TABLE telegram_messages ADD CONSTRAINT telegram_messages_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE;
ALTER TABLE telegram_messages ADD CONSTRAINT telegram_messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
