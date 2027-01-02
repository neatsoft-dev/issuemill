CREATE TABLE pull_steps (
  id uuid NOT NULL,
  pr text NOT NULL,
  head text NOT NULL,
  facts jsonb NOT NULL,
  next_step smallint NOT NULL,
  next_wait smallint,
  did_step smallint,
  did_wait smallint,
  at timestamp(3) with time zone NOT NULL,
  last_at timestamp(3) with time zone NOT NULL,
  passes integer DEFAULT 1 NOT NULL,
  CONSTRAINT pull_steps_pkey PRIMARY KEY (id)
);

CREATE INDEX pull_steps_newest ON pull_steps USING btree (pr, last_at DESC, id DESC);
