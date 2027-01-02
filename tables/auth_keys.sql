CREATE TABLE auth_keys (
  id integer GENERATED ALWAYS AS IDENTITY NOT NULL,
  user_id integer NOT NULL,
  method text NOT NULL,
  subject text NOT NULL,
  email text,
  secret text,
  proven_at timestamp with time zone,
  proven_email text GENERATED ALWAYS AS (
CASE
    WHEN (proven_at IS NULL) THEN NULL::text
    ELSE email
END) STORED,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT auth_keys_pkey PRIMARY KEY (id),
  CONSTRAINT auth_keys_id_user_key UNIQUE (id, user_id),
  CONSTRAINT auth_keys_method_subject_key UNIQUE (method, subject),
  CONSTRAINT auth_keys_email_check CHECK (((email = lower(btrim(email))) AND (length(email) <= 254))),
  CONSTRAINT auth_keys_method_check CHECK (((length(method) >= 1) AND (length(method) <= 64))),
  CONSTRAINT auth_keys_proven_email_check CHECK (((proven_at IS NULL) OR (email IS NOT NULL))),
  CONSTRAINT auth_keys_secret_check CHECK (((length(secret) >= 1) AND (length(secret) <= 1024))),
  CONSTRAINT auth_keys_subject_check CHECK (((length(subject) >= 1) AND (length(subject) <= 255)))
);

CREATE INDEX auth_keys_email_idx ON auth_keys USING btree (email) WHERE email IS NOT NULL;
CREATE INDEX auth_keys_user_id_idx ON auth_keys USING btree (user_id);

ALTER TABLE auth_keys ADD CONSTRAINT auth_keys_proven_email_owner_fkey FOREIGN KEY (proven_email, user_id) REFERENCES auth_email_owners(email, user_id);
ALTER TABLE auth_keys ADD CONSTRAINT auth_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE;

-- Referenced by: auth_passkeys CONSTRAINT auth_passkeys_key_fkey FOREIGN KEY (key_id, user_id) REFERENCES auth_keys(id, user_id) ON DELETE CASCADE
-- Referenced by: auth_sessions CONSTRAINT auth_sessions_key_fkey FOREIGN KEY (key_id, user_id) REFERENCES auth_keys(id, user_id) ON DELETE CASCADE
-- Referenced by: guest_switches CONSTRAINT guest_switches_key_fkey FOREIGN KEY (target_key_id, target_user_id) REFERENCES auth_keys(id, user_id) ON DELETE CASCADE
