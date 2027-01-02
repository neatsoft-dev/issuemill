CREATE TABLE asks (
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
  push_due_at timestamp(3) with time zone,
  CONSTRAINT asks_pkey PRIMARY KEY (id),
  CONSTRAINT asks_source_kind_question_key UNIQUE (source, kind, question)
);

CREATE INDEX asks_open ON asks USING btree (closed_at, created_at);

ALTER TABLE asks ADD CONSTRAINT asks_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL;
