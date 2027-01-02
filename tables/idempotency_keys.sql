CREATE TABLE idempotency_keys (
  user_id integer NOT NULL,
  key character varying(128) NOT NULL,
  command_name character varying(100) NOT NULL,
  request_hash character varying(64) NOT NULL,
  status smallint NOT NULL,
  result jsonb,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  claim_token uuid NOT NULL,
  CONSTRAINT idempotency_keys_pkey PRIMARY KEY (user_id, key),
  CONSTRAINT idempotency_keys_done_has_result_check CHECK (((status = 1) OR (result IS NOT NULL))),
  CONSTRAINT idempotency_keys_key_check CHECK (((length((key)::text) >= 1) AND (length((key)::text) <= 128))),
  CONSTRAINT idempotency_keys_status_check CHECK ((status = ANY (ARRAY[1, 2])))
);

CREATE INDEX idx_idempotency_keys_created ON idempotency_keys USING btree (created_at);

ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

COMMENT ON COLUMN idempotency_keys.status IS '1=started, 2=done';
