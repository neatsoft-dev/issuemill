CREATE TABLE tick_plan_inputs (
  repo text NOT NULL,
  refs text[] NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  order_refs text[],
  CONSTRAINT tick_plan_inputs_pkey PRIMARY KEY (repo)
);
