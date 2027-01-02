CREATE TABLE billing_founding_places (
  id uuid NOT NULL,
  plan_id character varying(64) NOT NULL,
  group_id uuid,
  checkout_ids text[] DEFAULT '{}'::text[] NOT NULL,
  checkout_key text,
  expires_at timestamp with time zone NOT NULL,
  subscription_id text,
  settled_at timestamp with time zone,
  checked_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT billing_founding_places_pkey PRIMARY KEY (id),
  CONSTRAINT billing_founding_places_plan_id_group_id_key UNIQUE (plan_id, group_id),
  CONSTRAINT billing_founding_places_subscription_id_key UNIQUE (subscription_id)
);

ALTER TABLE billing_founding_places ADD CONSTRAINT billing_founding_places_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL;
