CREATE TABLE operator_tokens (
  id uuid NOT NULL,
  name character varying(60) NOT NULL,
  token_hash character(64) NOT NULL,
  created_by integer NOT NULL,
  role smallint NOT NULL,
  access smallint NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  last_used_at timestamp with time zone,
  revoked_at timestamp with time zone,
  CONSTRAINT operator_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT operator_tokens_token_hash_key UNIQUE (token_hash),
  CONSTRAINT operator_tokens_access_check CHECK ((access = ANY (ARRAY[1, 2]))),
  CONSTRAINT operator_tokens_name_check CHECK (((length(btrim((name)::text)) >= 1) AND (length(btrim((name)::text)) <= 60))),
  CONSTRAINT operator_tokens_role_check CHECK ((role = ANY (ARRAY[2, 3, 4]))),
  CONSTRAINT operator_tokens_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text))
);

CREATE INDEX idx_operator_tokens_created_by ON operator_tokens USING btree (created_by, created_at DESC);

ALTER TABLE operator_tokens ADD CONSTRAINT operator_tokens_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE;
