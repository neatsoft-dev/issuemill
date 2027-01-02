CREATE TABLE account_groups (
  account text NOT NULL,
  group_id uuid NOT NULL,
  updated_by integer NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  weight smallint DEFAULT 1 NOT NULL,
  CONSTRAINT account_groups_pkey PRIMARY KEY (account),
  CONSTRAINT account_groups_account_group_id_key UNIQUE (account, group_id),
  CONSTRAINT account_groups_account_check CHECK ((account ~ '^[a-z0-9][a-z0-9-]{0,39}$'::text)),
  CONSTRAINT account_groups_weight_check CHECK (((weight >= 0) AND (weight <= 10)))
);

CREATE INDEX idx_account_groups_group ON account_groups USING btree (group_id);

ALTER TABLE account_groups ADD CONSTRAINT account_groups_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
