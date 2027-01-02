CREATE TABLE project_priorities (
  project text NOT NULL,
  "position" integer NOT NULL,
  weight integer NOT NULL,
  updated_by integer,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT project_priorities_pkey PRIMARY KEY (project),
  CONSTRAINT project_priorities_position_check CHECK (("position" >= 0)),
  CONSTRAINT project_priorities_weight_check CHECK (((weight >= 0) AND (weight <= 10)))
);
