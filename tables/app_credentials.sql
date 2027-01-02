CREATE TABLE app_credentials (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  name character varying(60) NOT NULL,
  redirect_uri character varying(2000) NOT NULL,
  secret_hash character(64) NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT app_credentials_pkey PRIMARY KEY (id),
  CONSTRAINT app_credentials_name_check CHECK (((length(btrim((name)::text)) >= 1) AND (length(btrim((name)::text)) <= 60))),
  CONSTRAINT app_credentials_redirect_uri_check CHECK (((redirect_uri)::text ~* '^https:'::text)),
  CONSTRAINT app_credentials_secret_hash_check CHECK ((secret_hash ~ '^[0-9a-f]{64}$'::text))
);

CREATE INDEX idx_app_credentials_user_id ON app_credentials USING btree (user_id, created_at DESC);

ALTER TABLE app_credentials ADD CONSTRAINT app_credentials_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
