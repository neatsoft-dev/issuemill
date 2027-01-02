CREATE TABLE file_uploads (
  id uuid NOT NULL,
  user_id integer,
  staging_key character varying(200) NOT NULL,
  name character varying(255) NOT NULL,
  content_type character varying(100) NOT NULL,
  size_bytes integer NOT NULL,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  settled_at timestamp(3) with time zone,
  record_kind character varying(40),
  record_id uuid,
  cancelled_at timestamp(3) with time zone,
  CONSTRAINT file_uploads_pkey PRIMARY KEY (id),
  CONSTRAINT file_uploads_staging_key_unique UNIQUE (staging_key),
  CONSTRAINT file_uploads_record_check CHECK (((record_kind IS NULL) = (record_id IS NULL))),
  CONSTRAINT file_uploads_size_check CHECK ((size_bytes >= 1))
);

CREATE INDEX idx_file_uploads_created ON file_uploads USING btree (created_at);
CREATE INDEX idx_file_uploads_record ON file_uploads USING btree (record_kind, record_id);
CREATE INDEX idx_file_uploads_user ON file_uploads USING btree (user_id);

ALTER TABLE file_uploads ADD CONSTRAINT file_uploads_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
