CREATE TABLE blog_upload_tokens (
  id uuid NOT NULL,
  name character varying(60) NOT NULL,
  token_hash character(64) NOT NULL,
  created_by integer NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  last_used_at timestamp with time zone,
  revoked_at timestamp with time zone,
  CONSTRAINT blog_upload_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT blog_upload_tokens_token_hash_key UNIQUE (token_hash),
  CONSTRAINT blog_upload_tokens_name_check CHECK (((length(btrim((name)::text)) >= 1) AND (length(btrim((name)::text)) <= 60))),
  CONSTRAINT blog_upload_tokens_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text))
);

CREATE INDEX idx_blog_upload_tokens_created_by ON blog_upload_tokens USING btree (created_by, created_at DESC);

ALTER TABLE blog_upload_tokens ADD CONSTRAINT blog_upload_tokens_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE;
