CREATE TABLE engine_limit_changes (
  id uuid NOT NULL,
  project text NOT NULL,
  old integer NOT NULL,
  new integer NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_limit_changes_pkey PRIMARY KEY (id)
);
