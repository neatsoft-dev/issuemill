CREATE TABLE retained_run_prs (
  run_id uuid NOT NULL,
  repo text NOT NULL,
  number integer NOT NULL,
  CONSTRAINT retained_run_prs_pkey PRIMARY KEY (run_id, repo, number)
);

ALTER TABLE retained_run_prs ADD CONSTRAINT retained_run_prs_run_id_fkey FOREIGN KEY (run_id) REFERENCES retained_runs(id) ON DELETE CASCADE;
