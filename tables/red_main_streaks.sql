CREATE TABLE red_main_streaks (
  repo text NOT NULL,
  pipeline integer NOT NULL,
  issue text,
  started_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  ended_at timestamp(3) with time zone,
  CONSTRAINT red_main_streaks_pkey PRIMARY KEY (repo, started_at)
);

CREATE UNIQUE INDEX red_main_streaks_one_open ON red_main_streaks USING btree (repo) WHERE ended_at IS NULL;
