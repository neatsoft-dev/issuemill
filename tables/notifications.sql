CREATE SEQUENCE notifications_id_seq;

CREATE TABLE notifications (
  id bigint DEFAULT nextval('notifications_id_seq'::regclass) NOT NULL,
  user_id integer NOT NULL,
  kind character varying(64) NOT NULL,
  payload jsonb DEFAULT '{}'::jsonb NOT NULL,
  link text NOT NULL,
  read_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT notifications_pkey PRIMARY KEY (id),
  CONSTRAINT notifications_kind_check CHECK (((length(btrim((kind)::text)) >= 1) AND (length(btrim((kind)::text)) <= 64))),
  CONSTRAINT notifications_link_check CHECK ((((length(link) >= 1) AND (length(link) <= 500)) AND (link ~~ '/%'::text) AND (link !~~ '//%'::text) AND (POSITION(('\'::text) IN (link)) = 0) AND (link !~ '[[:space:][:cntrl:]]'::text)))
);

ALTER SEQUENCE notifications_id_seq OWNED BY notifications.id;

CREATE INDEX idx_notifications_read_at ON notifications USING btree (read_at) WHERE read_at IS NOT NULL;
CREATE INDEX idx_notifications_unread ON notifications USING btree (user_id) WHERE read_at IS NULL;
CREATE INDEX idx_notifications_unread_created_at ON notifications USING btree (created_at) WHERE read_at IS NULL;
CREATE INDEX idx_notifications_user_id_desc ON notifications USING btree (user_id, id DESC);

ALTER TABLE notifications ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

-- Referenced by: push_messages CONSTRAINT push_messages_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE
-- Referenced by: telegram_messages CONSTRAINT telegram_messages_notification_id_fkey FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE
