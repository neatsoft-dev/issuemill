CREATE TABLE waiting (
  project text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  url text NOT NULL,
  reason text NOT NULL,
  author text NOT NULL,
  since timestamp(3) with time zone NOT NULL,
  CONSTRAINT waiting_pkey PRIMARY KEY (project, url),
  CONSTRAINT waiting_kind_check CHECK ((kind = ANY (ARRAY['manual'::text, 'question'::text, 'gate-failed'::text, 'no-green-check'::text, 'outside'::text])))
);
