CREATE TABLE tick_red_mains (
  repo text NOT NULL,
  pipeline integer NOT NULL,
  issue text,
  since timestamp(3) with time zone DEFAULT now() NOT NULL,
  failed jsonb DEFAULT '[]'::jsonb NOT NULL,
  live boolean DEFAULT false NOT NULL,
  CONSTRAINT tick_red_mains_pkey PRIMARY KEY (repo)
);
