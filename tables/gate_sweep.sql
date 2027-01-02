CREATE TABLE gate_sweep (
  id boolean DEFAULT true NOT NULL,
  swept_at timestamp(3) with time zone NOT NULL,
  owed text[] DEFAULT '{}'::text[] NOT NULL,
  CONSTRAINT gate_sweep_pkey PRIMARY KEY (id),
  CONSTRAINT gate_sweep_id_check CHECK (id)
);
