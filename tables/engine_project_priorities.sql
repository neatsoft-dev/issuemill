CREATE TABLE engine_project_priorities (
  project text NOT NULL,
  weight integer NOT NULL,
  focus_until text,
  updated_at timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_project_priorities_pkey PRIMARY KEY (project),
  CONSTRAINT engine_project_priorities_weight_check CHECK (((weight >= 0) AND (weight <= 10)))
);
