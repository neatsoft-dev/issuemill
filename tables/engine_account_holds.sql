CREATE TABLE engine_account_holds (
  account text NOT NULL,
  until timestamp(3) with time zone NOT NULL,
  run_id uuid NOT NULL,
  created_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  failures_wait_ms integer,
  sign_in boolean DEFAULT false NOT NULL,
  CONSTRAINT engine_account_holds_pkey PRIMARY KEY (account),
  CONSTRAINT engine_account_holds_account_check CHECK ((account ~ '^[a-z0-9][a-z0-9-]{0,39}$'::text)),
  CONSTRAINT engine_account_holds_failures_wait_ms_check CHECK ((failures_wait_ms > 0))
);
