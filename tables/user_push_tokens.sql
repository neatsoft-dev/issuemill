CREATE SEQUENCE user_push_tokens_id_seq AS integer;

CREATE TABLE user_push_tokens (
  id integer DEFAULT nextval('user_push_tokens_id_seq'::regclass) NOT NULL,
  user_id integer,
  device_id character varying(256) NOT NULL,
  endpoint text NOT NULL,
  auth character varying(256) NOT NULL,
  p256dh character varying(256) NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  deleted_at timestamp with time zone,
  session_id integer,
  device_name text DEFAULT ''::text NOT NULL,
  CONSTRAINT user_push_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT user_push_tokens_device_name_check CHECK ((length(device_name) <= 100)),
  CONSTRAINT user_push_tokens_endpoint_check CHECK ((length(endpoint) <= 2048))
);

ALTER SEQUENCE user_push_tokens_id_seq OWNED BY user_push_tokens.id;

CREATE INDEX idx_user_push_tokens_by_deleted_at ON user_push_tokens USING btree (deleted_at);
CREATE INDEX idx_user_push_tokens_by_device_user ON user_push_tokens USING btree (device_id, user_id);
CREATE INDEX idx_user_push_tokens_by_user_id_deleted_at ON user_push_tokens USING btree (user_id, deleted_at);
CREATE UNIQUE INDEX idx_user_push_tokens_live_by_user_device ON user_push_tokens USING btree (user_id, device_id) WHERE deleted_at IS NULL;

ALTER TABLE user_push_tokens ADD CONSTRAINT user_push_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

CREATE TRIGGER erase_deleted_push_credentials BEFORE UPDATE OF deleted_at ON user_push_tokens FOR EACH ROW WHEN (new.deleted_at IS NOT NULL) EXECUTE FUNCTION erase_deleted_push_credentials();

COMMENT ON COLUMN user_push_tokens.endpoint IS 'Limits from PUSH_SUBSCRIPTION_LIMITS (@spy4x/platform/model). Must never get a btree index: 2048 characters can be 8192 bytes, past what a btree index row holds.';
COMMENT ON COLUMN user_push_tokens.session_id IS 'Session that stored the row, so ending that session removes it. No foreign key: some steps delete the session before removing its rows.';
