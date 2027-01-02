CREATE TABLE docs_runs (
  id uuid NOT NULL,
  project text NOT NULL,
  kind smallint NOT NULL,
  state smallint NOT NULL,
  tree text,
  merged_until timestamp(3) with time zone NOT NULL,
  rest integer DEFAULT 0 NOT NULL,
  pull integer,
  passed boolean,
  detail text DEFAULT ''::text NOT NULL,
  created_at timestamp(3) with time zone NOT NULL,
  ended_at timestamp(3) with time zone,
  line_offset integer DEFAULT 0 NOT NULL,
  CONSTRAINT docs_runs_pkey PRIMARY KEY (id),
  CONSTRAINT docs_runs_ended_check CHECK (((state = 1) = (ended_at IS NULL))),
  CONSTRAINT docs_runs_kind_check CHECK (((kind >= 1) AND (kind <= 3))),
  CONSTRAINT docs_runs_line_offset_check CHECK ((line_offset >= 0)),
  CONSTRAINT docs_runs_state_check CHECK (((state >= 1) AND (state <= 3)))
);

CREATE INDEX docs_runs_by_project ON docs_runs USING btree (project, created_at DESC);
CREATE UNIQUE INDEX docs_runs_one_running ON docs_runs USING btree (project) WHERE state = 1;
