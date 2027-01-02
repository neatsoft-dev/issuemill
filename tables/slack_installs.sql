CREATE TABLE slack_installs (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  team_id text NOT NULL,
  team_name text,
  app_id text NOT NULL,
  bot_user_id text NOT NULL,
  scopes text NOT NULL,
  channel_id text,
  bot_token_encrypted text NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  installer_slack_id text,
  CONSTRAINT slack_installs_pkey PRIMARY KEY (id),
  CONSTRAINT slack_installs_team_id_key UNIQUE (team_id)
);

CREATE INDEX idx_slack_installs_user_id ON slack_installs USING btree (user_id);

ALTER TABLE slack_installs ADD CONSTRAINT slack_installs_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
