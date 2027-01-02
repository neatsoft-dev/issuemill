CREATE TABLE runs (
  id uuid NOT NULL,
  name text NOT NULL,
  mode smallint NOT NULL,
  model text NOT NULL,
  effort text NOT NULL,
  cwd text NOT NULL,
  deadline_sec integer NOT NULL,
  budget_micros bigint NOT NULL,
  max_turns integer NOT NULL,
  allow text[] DEFAULT '{}'::text[] NOT NULL,
  started_at timestamp(3) with time zone NOT NULL,
  ended_at timestamp(3) with time zone,
  status smallint DEFAULT 1 NOT NULL,
  activity text,
  cost_micros bigint,
  turns integer,
  result jsonb,
  events_offset bigint DEFAULT 0 NOT NULL,
  estimate_micros bigint DEFAULT 0 NOT NULL,
  estimate_recent jsonb DEFAULT '[]'::jsonb NOT NULL,
  issue text,
  cause text,
  finishing boolean DEFAULT false NOT NULL,
  account text DEFAULT 'personal'::text NOT NULL,
  resume_id uuid,
  provider smallint DEFAULT 1 NOT NULL,
  stream_state jsonb,
  closing_steps smallint[] DEFAULT '{}'::smallint[] NOT NULL,
  worker_node uuid,
  place smallint DEFAULT 1 NOT NULL,
  cloud_branch text,
  cloud_session text,
  CONSTRAINT runs_pkey PRIMARY KEY (id),
  CONSTRAINT runs_cause_check CHECK ((cause = ANY (ARRAY['merge'::text, 'conflict'::text, 'red-ci'::text, 'merge-stopped'::text, 'handoff'::text]))),
  CONSTRAINT runs_ended_check CHECK (((status = 1) = (ended_at IS NULL))),
  CONSTRAINT runs_limits_check CHECK (((deadline_sec > 0) AND (budget_micros > 0) AND (max_turns > 0))),
  CONSTRAINT runs_mode_check CHECK ((mode = ANY (ARRAY[1, 2, 3, 4]))),
  CONSTRAINT runs_name_check CHECK (((length(name) >= 1) AND (length(name) <= 100))),
  CONSTRAINT runs_place_check CHECK ((place = ANY (ARRAY[1, 2]))),
  CONSTRAINT runs_provider_check CHECK (((provider >= 1) AND (provider <= 3))),
  CONSTRAINT runs_status_check CHECK (((status >= 1) AND (status <= 11)))
);

CREATE INDEX runs_by_project ON runs USING btree (split_part(split_part(issue, '#'::text, 1), '/'::text, 2), started_at DESC) WHERE issue IS NOT NULL;
CREATE INDEX runs_by_start ON runs USING btree (started_at DESC);
CREATE INDEX runs_closing_due ON runs USING btree (ended_at) WHERE closing_steps <> '{}'::smallint[];
CREATE INDEX runs_lead_by_issue ON runs USING btree (lower(issue), started_at DESC) WHERE mode = 3;
CREATE UNIQUE INDEX runs_one_lead_per_issue ON runs USING btree (issue) WHERE status = 1 AND mode = 3 AND issue IS NOT NULL;
CREATE INDEX runs_running ON runs USING btree (started_at) WHERE status = 1;

ALTER TABLE runs ADD CONSTRAINT runs_resume_id_fkey FOREIGN KEY (resume_id) REFERENCES runs(id);

COMMENT ON COLUMN runs.place IS 'Where the run executes: 1 local systemd unit, 2 cloud session.';
COMMENT ON COLUMN runs.cloud_branch IS 'The branch a cloud run pushes to; NULL for local runs.';
COMMENT ON COLUMN runs.cloud_session IS 'The cloud session id or identifier; NULL for local runs.';

-- Referenced by: asks CONSTRAINT asks_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL
-- Referenced by: chat_turns CONSTRAINT chat_turns_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id)
-- Referenced by: chats CONSTRAINT chats_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id)
-- Referenced by: lessons CONSTRAINT lessons_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL
-- Referenced by: pushes CONSTRAINT pushes_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL
-- Referenced by: run_events CONSTRAINT run_events_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
-- Referenced by: runs CONSTRAINT runs_resume_id_fkey FOREIGN KEY (resume_id) REFERENCES runs(id)
