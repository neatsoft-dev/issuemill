CREATE TABLE guest_reminders (
  user_id integer NOT NULL,
  kind smallint NOT NULL,
  sent_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT guest_reminders_pkey PRIMARY KEY (user_id, kind),
  CONSTRAINT guest_reminders_kind_check CHECK (((kind >= 1) AND (kind <= 3)))
);

ALTER TABLE guest_reminders ADD CONSTRAINT guest_reminders_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
