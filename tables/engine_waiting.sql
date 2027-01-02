CREATE TABLE engine_waiting (
  project text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  url text NOT NULL,
  reason text NOT NULL,
  author text NOT NULL,
  since timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_waiting_pkey PRIMARY KEY (project, url)
);
