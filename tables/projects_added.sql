CREATE TABLE projects_added (
  name text NOT NULL,
  repo text NOT NULL,
  added_by integer,
  added_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  "position" integer,
  CONSTRAINT projects_added_pkey PRIMARY KEY (name),
  CONSTRAINT projects_added_repo_check CHECK (((repo ~ '^[A-Za-z0-9-]+/[^/]+$'::text) AND (repo = ((split_part(repo, '/'::text, 1) || '/'::text) || name))))
);
