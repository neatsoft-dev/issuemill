CREATE TABLE engine_lessons (
  id uuid NOT NULL,
  run_id uuid,
  at timestamp(3) with time zone NOT NULL,
  kind text NOT NULL,
  minutes double precision,
  tokens bigint,
  detail text NOT NULL,
  status text DEFAULT 'open'::text NOT NULL,
  closed_reason text,
  CONSTRAINT engine_lessons_pkey PRIMARY KEY (id)
);
