CREATE TABLE retained_runs (
  id uuid NOT NULL,
  issue text,
  cwd text NOT NULL,
  account text NOT NULL,
  mode smallint NOT NULL,
  status smallint NOT NULL,
  provider smallint NOT NULL,
  started_at timestamp(3) with time zone NOT NULL,
  ended_at timestamp(3) with time zone NOT NULL,
  cost_micros bigint,
  estimate_micros bigint NOT NULL,
  cause text,
  is_chat boolean NOT NULL,
  has_merge boolean NOT NULL,
  CONSTRAINT retained_runs_pkey PRIMARY KEY (id)
);

-- Referenced by: retained_run_prs CONSTRAINT retained_run_prs_run_id_fkey FOREIGN KEY (run_id) REFERENCES retained_runs(id) ON DELETE CASCADE
