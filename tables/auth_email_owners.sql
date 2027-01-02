CREATE TABLE auth_email_owners (
  email text NOT NULL,
  user_id integer NOT NULL,
  CONSTRAINT auth_email_owners_pkey PRIMARY KEY (email),
  CONSTRAINT auth_email_owners_email_user_key UNIQUE (email, user_id)
);

CREATE INDEX auth_email_owners_user_id_idx ON auth_email_owners USING btree (user_id);

ALTER TABLE auth_email_owners ADD CONSTRAINT auth_email_owners_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE;

-- Referenced by: auth_keys CONSTRAINT auth_keys_proven_email_owner_fkey FOREIGN KEY (proven_email, user_id) REFERENCES auth_email_owners(email, user_id)
