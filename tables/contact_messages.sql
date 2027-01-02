CREATE TABLE contact_messages (
  id uuid NOT NULL,
  name text NOT NULL,
  email text NOT NULL,
  service text NOT NULL,
  message text NOT NULL,
  language text,
  created_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT contact_messages_pkey PRIMARY KEY (id),
  CONSTRAINT contact_messages_email_check CHECK (((char_length(email) >= 3) AND (char_length(email) <= 320))),
  CONSTRAINT contact_messages_message_check CHECK (((char_length(message) >= 10) AND (char_length(message) <= 5000))),
  CONSTRAINT contact_messages_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 100))),
  CONSTRAINT contact_messages_service_check CHECK ((service = ANY (ARRAY['question'::text, 'setup'::text, 'managed'::text, 'team-workflow'::text])))
);

CREATE INDEX contact_messages_by_age ON contact_messages USING btree (created_at);
