CREATE TABLE demo_seeds (
  data_seed integer NOT NULL,
  seeded_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT demo_seeds_pkey PRIMARY KEY (data_seed)
);
