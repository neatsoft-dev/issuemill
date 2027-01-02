CREATE TABLE pushes (
  id uuid NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  kind smallint NOT NULL,
  title text NOT NULL,
  run_id uuid,
  live boolean NOT NULL,
  notice_title_hash text,
  CONSTRAINT pushes_pkey PRIMARY KEY (id),
  CONSTRAINT pushes_kind_check CHECK (((kind >= 1) AND (kind <= 6)))
);

CREATE INDEX pushes_by_kind ON pushes USING btree (kind, at);

ALTER TABLE pushes ADD CONSTRAINT pushes_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL;
