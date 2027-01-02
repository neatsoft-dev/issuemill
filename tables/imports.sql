CREATE TABLE imports (
  id uuid NOT NULL,
  group_id uuid NOT NULL,
  user_id integer NOT NULL,
  kind character varying(64) NOT NULL,
  status smallint NOT NULL,
  file_name character varying(255) NOT NULL,
  file_size integer NOT NULL,
  file bytea,
  columns jsonb,
  sample jsonb,
  mapping jsonb,
  row_count integer,
  saved_count integer,
  error_count integer,
  failure character varying(500),
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  read_at timestamp(3) with time zone,
  failed_at timestamp(3) with time zone,
  commit_requested_at timestamp(3) with time zone,
  committed_at timestamp(3) with time zone,
  undone_at timestamp(3) with time zone,
  options jsonb,
  choices jsonb,
  skipped_count integer,
  keep jsonb,
  input_reason character varying(64),
  input_payload jsonb,
  CONSTRAINT imports_pkey PRIMARY KEY (id),
  CONSTRAINT imports_failure_check CHECK (((failure IS NULL) = (failed_at IS NULL))),
  CONSTRAINT imports_file_size_check CHECK ((file_size >= 0)),
  CONSTRAINT imports_input_check CHECK (((input_reason IS NOT NULL) = (status = 7))),
  CONSTRAINT imports_status_check CHECK (((status >= 1) AND (status <= 7)))
);

CREATE INDEX idx_imports_created ON imports USING btree (created_at) WHERE committed_at IS NULL;
CREATE INDEX idx_imports_group_user_created ON imports USING btree (group_id, user_id, created_at DESC);
CREATE INDEX idx_imports_user ON imports USING btree (user_id);

ALTER TABLE imports ADD CONSTRAINT imports_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE imports ADD CONSTRAINT imports_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

-- Referenced by: import_records CONSTRAINT import_records_import_id_fkey FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE
