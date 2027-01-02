CREATE TABLE engine_waiting_checks (
  repo text NOT NULL,
  checked_at timestamp(3) with time zone NOT NULL,
  error text,
  CONSTRAINT engine_waiting_checks_pkey PRIMARY KEY (repo)
);
