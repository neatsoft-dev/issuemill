CREATE TABLE tick_load_holds (
  tick_id uuid NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  signal text NOT NULL,
  value double precision NOT NULL,
  lim double precision NOT NULL,
  let_through jsonb,
  CONSTRAINT tick_load_holds_pkey PRIMARY KEY (tick_id)
);
