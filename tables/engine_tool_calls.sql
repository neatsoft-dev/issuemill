CREATE TABLE engine_tool_calls (
  id text NOT NULL,
  session_id text NOT NULL,
  name text NOT NULL,
  input text NOT NULL,
  started_at timestamp(3) with time zone NOT NULL,
  ended_at timestamp(3) with time zone,
  duration_ms bigint,
  is_error boolean,
  output text,
  resumed_agent_id text,
  CONSTRAINT engine_tool_calls_pkey PRIMARY KEY (id)
);

CREATE INDEX engine_tool_calls_by_session ON engine_tool_calls USING btree (session_id);
CREATE INDEX engine_tool_calls_ci_waits ON engine_tool_calls USING btree (started_at) WHERE name = 'Bash'::text AND (input ~~* ANY (ARRAY['%gh pr checks%'::text, '%gh run watch%'::text, '%--watch%'::text, '%woodpecker%'::text]));
CREATE INDEX engine_tool_calls_timed ON engine_tool_calls USING btree (started_at) INCLUDE (duration_ms, session_id) WHERE duration_ms IS NOT NULL;
