CREATE TABLE engine_project_limits (
  project text NOT NULL,
  max_leads integer NOT NULL,
  updated_at timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_project_limits_pkey PRIMARY KEY (project),
  CONSTRAINT engine_project_limits_max_leads_check CHECK ((max_leads >= 0))
);
