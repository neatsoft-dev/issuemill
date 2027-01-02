CREATE TABLE data_exports (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  requested_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  ready_at timestamp with time zone,
  expires_at timestamp with time zone,
  expired_at timestamp with time zone,
  size_bytes bigint,
  CONSTRAINT data_exports_pkey PRIMARY KEY (id),
  CONSTRAINT data_exports_ready_check CHECK ((((ready_at IS NULL) = (expires_at IS NULL)) AND ((ready_at IS NULL) = (size_bytes IS NULL)))),
  CONSTRAINT data_exports_size_check CHECK ((size_bytes >= 0))
);

CREATE INDEX idx_data_exports_user_requested ON data_exports USING btree (user_id, requested_at DESC);

ALTER TABLE data_exports ADD CONSTRAINT data_exports_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE;
