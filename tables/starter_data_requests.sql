CREATE TABLE starter_data_requests (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  done_at timestamp with time zone,
  language text,
  CONSTRAINT starter_data_requests_pkey PRIMARY KEY (id),
  CONSTRAINT starter_data_requests_user_id_key UNIQUE (user_id)
);

ALTER TABLE starter_data_requests ADD CONSTRAINT starter_data_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE;
