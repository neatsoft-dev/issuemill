CREATE TABLE file_reservations (
  id uuid NOT NULL,
  run_id uuid NOT NULL,
  project text NOT NULL,
  branch text NOT NULL,
  path text NOT NULL,
  reserved_at timestamp(3) with time zone,
  expires_at timestamp(3) with time zone,
  warned_of uuid,
  landed_commit text,
  first_changed_at timestamp(3) with time zone,
  conflicted boolean DEFAULT false NOT NULL,
  CONSTRAINT file_reservations_pkey PRIMARY KEY (id)
);

CREATE UNIQUE INDEX file_reservations_open ON file_reservations USING btree (run_id, path) WHERE landed_commit IS NULL;
CREATE INDEX file_reservations_project_path ON file_reservations USING btree (project, path) WHERE landed_commit IS NULL;

COMMENT ON TABLE file_reservations IS 'Files running leads reserved before editing (and later landed unreserved rows).';
