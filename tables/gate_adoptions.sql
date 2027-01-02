CREATE TABLE gate_adoptions (
  pr text NOT NULL,
  head text NOT NULL,
  adopted_at timestamp(3) with time zone NOT NULL,
  CONSTRAINT gate_adoptions_pkey PRIMARY KEY (pr, head)
);
