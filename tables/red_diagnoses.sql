CREATE TABLE red_diagnoses (
  pr text NOT NULL,
  key text NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  CONSTRAINT red_diagnoses_pkey PRIMARY KEY (pr)
);
