CREATE TABLE tick_release_steps (
  release_id integer NOT NULL,
  stage text NOT NULL,
  CONSTRAINT tick_release_steps_pkey PRIMARY KEY (release_id, stage)
);
