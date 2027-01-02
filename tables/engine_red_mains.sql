CREATE TABLE engine_red_mains (
  repo text NOT NULL,
  pipeline integer NOT NULL,
  issue text,
  alerted boolean DEFAULT false NOT NULL,
  CONSTRAINT engine_red_mains_pkey PRIMARY KEY (repo)
);
