CREATE TABLE project_stops (
  project text NOT NULL,
  reason text NOT NULL,
  updated_by integer NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT project_stops_pkey PRIMARY KEY (project)
);
