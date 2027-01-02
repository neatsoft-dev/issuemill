CREATE TABLE queue_projects (
  project text NOT NULL,
  shadow boolean DEFAULT true NOT NULL,
  updated_at timestamp(3) with time zone NOT NULL,
  holds_carried_at timestamp(3) with time zone,
  required_checks text[] DEFAULT '{}'::text[] NOT NULL,
  merge_without_ci boolean DEFAULT false NOT NULL,
  merge_on_green boolean DEFAULT false NOT NULL,
  repo_id bigint,
  merge_all boolean DEFAULT false NOT NULL,
  manual_only boolean DEFAULT false NOT NULL,
  repo_name text,
  restart_main boolean DEFAULT false NOT NULL,
  approval_checks text[] DEFAULT '{}'::text[] NOT NULL,
  trunk_check text,
  cloud_enabled boolean DEFAULT false NOT NULL,
  reserve_files boolean DEFAULT false NOT NULL,
  CONSTRAINT queue_projects_pkey PRIMARY KEY (project)
);

COMMENT ON COLUMN queue_projects.cloud_enabled IS 'Whether leads in this project may run in cloud sessions.';
COMMENT ON COLUMN queue_projects.reserve_files IS 'Whether leads reserve files they plan to change and see overlapping reservations.';
