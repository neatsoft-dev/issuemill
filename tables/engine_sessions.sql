CREATE TABLE engine_sessions (
  id text NOT NULL,
  transcript_session text NOT NULL,
  parent_id text,
  is_subagent boolean NOT NULL,
  agent_type text,
  description text,
  spawn_tool_use_id text,
  project text NOT NULL,
  cwd text,
  git_branch text,
  entrypoint text,
  title text,
  started_at timestamp(3) with time zone,
  ended_at timestamp(3) with time zone,
  CONSTRAINT engine_sessions_pkey PRIMARY KEY (id)
);

CREATE INDEX engine_sessions_by_parent ON engine_sessions USING btree (parent_id);
