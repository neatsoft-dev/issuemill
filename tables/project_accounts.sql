CREATE TABLE project_accounts (
  project text NOT NULL,
  account text,
  updated_by integer NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  group_id uuid NOT NULL,
  CONSTRAINT project_accounts_pkey PRIMARY KEY (project),
  CONSTRAINT project_accounts_account_check CHECK ((account ~ '^[a-z0-9][a-z0-9-]{0,39}$'::text))
);

CREATE INDEX idx_project_accounts_group ON project_accounts USING btree (group_id);

ALTER TABLE project_accounts ADD CONSTRAINT project_accounts_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
