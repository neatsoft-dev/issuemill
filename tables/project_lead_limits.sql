CREATE TABLE project_lead_limits (
  project text NOT NULL,
  max_leads integer NOT NULL,
  updated_by integer,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT project_lead_limits_pkey PRIMARY KEY (project),
  CONSTRAINT project_lead_limits_max_leads_check CHECK (((max_leads >= 0) AND (max_leads <= 10)))
);
