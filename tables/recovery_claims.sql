CREATE TABLE recovery_claims (
  key text NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  pending_run_id uuid,
  CONSTRAINT recovery_claims_pkey PRIMARY KEY (key)
);

CREATE INDEX recovery_pending ON recovery_claims USING btree (pending_run_id) WHERE pending_run_id IS NOT NULL;
