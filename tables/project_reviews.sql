CREATE TABLE project_reviews (
  project text NOT NULL,
  updated_by integer NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT project_reviews_pkey PRIMARY KEY (project)
);
