CREATE TABLE engine_projects (
  name text NOT NULL,
  repo text NOT NULL,
  added_at timestamp(3) with time zone NOT NULL,
  "position" integer NOT NULL,
  CONSTRAINT engine_projects_pkey PRIMARY KEY (name)
);
