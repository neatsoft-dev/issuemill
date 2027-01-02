CREATE TABLE run_events (
  id uuid NOT NULL,
  run_id uuid NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  kind smallint NOT NULL,
  detail text NOT NULL,
  CONSTRAINT run_events_pkey PRIMARY KEY (id),
  CONSTRAINT run_events_kind_check CHECK (((kind >= 1) AND (kind <= 15)))
);

CREATE INDEX run_events_by_run ON run_events USING btree (run_id, kind, id);

ALTER TABLE run_events ADD CONSTRAINT run_events_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE;
