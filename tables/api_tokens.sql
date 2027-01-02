CREATE TABLE api_tokens (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  group_id uuid,
  name character varying(60) NOT NULL,
  token_hash character(64),
  access smallint NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  expires_at timestamp with time zone,
  last_used_at timestamp with time zone,
  revoked_at timestamp with time zone,
  oauth_client_id text,
  oauth_loopback boolean,
  oauth_client_name character varying(100),
  CONSTRAINT api_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT api_tokens_token_hash_key UNIQUE (token_hash),
  CONSTRAINT api_tokens_access_check CHECK ((access = ANY (ARRAY[1, 2]))),
  CONSTRAINT api_tokens_credential_check CHECK ((num_nonnulls(token_hash, oauth_client_id) = 1)),
  CONSTRAINT api_tokens_name_check CHECK (((length(btrim((name)::text)) >= 1) AND (length(btrim((name)::text)) <= 60))),
  CONSTRAINT api_tokens_oauth_client_id_check CHECK (((length(oauth_client_id) >= 1) AND (length(oauth_client_id) <= 2048))),
  CONSTRAINT api_tokens_oauth_client_name_check CHECK (((oauth_client_name IS NULL) OR (oauth_client_id IS NOT NULL))),
  CONSTRAINT api_tokens_oauth_expiry_check CHECK (((oauth_client_id IS NULL) OR (expires_at IS NOT NULL))),
  CONSTRAINT api_tokens_oauth_group_check CHECK (((oauth_client_id IS NULL) = (group_id IS NOT NULL))),
  CONSTRAINT api_tokens_oauth_loopback_check CHECK (((oauth_client_id IS NULL) = (oauth_loopback IS NULL))),
  CONSTRAINT api_tokens_oauth_read_only_check CHECK (((oauth_client_id IS NULL) OR (access = 1))),
  CONSTRAINT api_tokens_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text))
);

CREATE INDEX idx_api_tokens_group_id ON api_tokens USING btree (group_id);
CREATE INDEX idx_api_tokens_user_id ON api_tokens USING btree (user_id, created_at DESC);

ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
