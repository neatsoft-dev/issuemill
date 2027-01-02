CREATE TABLE engine_accounts (
  account text NOT NULL,
  seen_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  provider smallint DEFAULT 1 NOT NULL,
  quota_primary text,
  CONSTRAINT engine_accounts_pkey PRIMARY KEY (account),
  CONSTRAINT engine_accounts_account_check CHECK ((account ~ '^[a-z0-9][a-z0-9-]{0,39}$'::text)),
  CONSTRAINT engine_accounts_provider_check CHECK (((provider >= 1) AND (provider <= 3))),
  CONSTRAINT engine_accounts_quota_primary_check CHECK ((quota_primary ~ '^[a-z0-9][a-z0-9-]{0,39}$'::text))
);
