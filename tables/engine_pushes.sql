CREATE TABLE engine_pushes (
  id uuid NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  run_id uuid,
  CONSTRAINT engine_pushes_pkey PRIMARY KEY (id)
);

CREATE INDEX engine_pushes_run_id_at ON engine_pushes USING btree (run_id, at);
