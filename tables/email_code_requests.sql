CREATE TABLE email_code_requests (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  email text NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT email_code_requests_pkey PRIMARY KEY (id),
  CONSTRAINT email_code_requests_email_check CHECK (((length(email) >= 3) AND (length(email) <= 254)))
);

CREATE INDEX email_code_requests_user_id_idx ON email_code_requests USING btree (user_id);

ALTER TABLE email_code_requests ADD CONSTRAINT email_code_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE;
