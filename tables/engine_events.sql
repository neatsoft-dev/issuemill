CREATE TABLE engine_events (
  source_rowid bigint NOT NULL,
  run_id uuid NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  kind text NOT NULL,
  detail text NOT NULL,
  CONSTRAINT engine_events_pkey PRIMARY KEY (source_rowid)
);

CREATE INDEX engine_events_by_run ON engine_events USING btree (run_id, at);
CREATE INDEX engine_events_continued ON engine_events USING btree (detail) WHERE kind = 'continued'::text;
