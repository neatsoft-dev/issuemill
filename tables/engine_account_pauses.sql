CREATE TABLE engine_account_pauses (
  account text NOT NULL,
  reason text NOT NULL,
  until timestamp(3) with time zone,
  updated_by integer NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT engine_account_pauses_pkey PRIMARY KEY (account),
  CONSTRAINT engine_account_pauses_account_check CHECK ((account ~ '^[a-z0-9][a-z0-9-]{0,39}$'::text)),
  CONSTRAINT engine_account_pauses_reason_check CHECK ((reason <> ''::text))
);
