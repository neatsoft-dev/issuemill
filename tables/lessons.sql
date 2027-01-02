CREATE TABLE lessons (
  id uuid NOT NULL,
  run_id uuid,
  at timestamp(3) with time zone NOT NULL,
  kind text NOT NULL,
  minutes double precision,
  tokens bigint,
  detail text NOT NULL,
  status text DEFAULT 'open'::text NOT NULL,
  closed_reason text,
  CONSTRAINT lessons_pkey PRIMARY KEY (id),
  CONSTRAINT lessons_status_check CHECK ((status = ANY (ARRAY['open'::text, 'closed'::text])))
);

CREATE INDEX lessons_by_kind ON lessons USING btree (kind, status, at);

ALTER TABLE lessons ADD CONSTRAINT lessons_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL;
