CREATE TABLE waiting_triage (
  project text NOT NULL,
  row_key text NOT NULL,
  request jsonb NOT NULL,
  disposition text NOT NULL,
  while_stopped boolean DEFAULT false NOT NULL,
  reason text DEFAULT ''::text NOT NULL,
  prerequisite text,
  CONSTRAINT waiting_triage_pkey PRIMARY KEY (project, row_key),
  CONSTRAINT waiting_triage_check CHECK (((NOT while_stopped) OR (disposition = 'deferred'::text))),
  CONSTRAINT waiting_triage_disposition_check CHECK ((disposition = ANY (ARRAY['agent'::text, 'repeated'::text, 'deferred'::text, 'completed'::text])))
);
