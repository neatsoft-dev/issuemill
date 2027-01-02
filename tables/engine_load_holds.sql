CREATE TABLE engine_load_holds (
  source_rowid bigint NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  signal text NOT NULL,
  value double precision NOT NULL,
  lim double precision,
  let_through jsonb,
  CONSTRAINT engine_load_holds_pkey PRIMARY KEY (source_rowid)
);
