CREATE TABLE queue_evidence (
  id uuid NOT NULL,
  issue text NOT NULL,
  run_id uuid NOT NULL,
  reason text,
  evidence text NOT NULL,
  created_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  applied_at timestamp(3) with time zone,
  CONSTRAINT queue_evidence_pkey PRIMARY KEY (id),
  CONSTRAINT queue_evidence_evidence_check CHECK (((char_length(evidence) >= 1) AND (char_length(evidence) <= 2000)))
);

CREATE UNIQUE INDEX queue_evidence_live ON queue_evidence USING btree (lower(issue), COALESCE(reason, ''::text)) WHERE applied_at IS NULL;
