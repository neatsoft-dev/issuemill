CREATE TABLE engine_asks (
  id uuid NOT NULL,
  project text NOT NULL,
  issue text,
  run_id uuid,
  source text NOT NULL,
  kind text NOT NULL,
  question text NOT NULL,
  options jsonb DEFAULT '[]'::jsonb NOT NULL,
  context text DEFAULT ''::text NOT NULL,
  url text,
  created_at timestamp(3) with time zone NOT NULL,
  answer text,
  answered_at timestamp(3) with time zone,
  closed_at timestamp(3) with time zone,
  commented_at timestamp(3) with time zone,
  CONSTRAINT engine_asks_pkey PRIMARY KEY (id),
  CONSTRAINT engine_asks_source_kind_question_key UNIQUE (source, kind, question) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX engine_asks_open ON engine_asks USING btree (closed_at, created_at);
