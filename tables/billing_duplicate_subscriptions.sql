CREATE TABLE billing_duplicate_subscriptions (
  id uuid NOT NULL,
  group_id uuid,
  provider_subscription_id character varying(255) CONSTRAINT billing_duplicate_subscriptio_provider_subscription_id_not_null NOT NULL,
  provider_customer_id character varying(255) NOT NULL,
  detected_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  canceled_at timestamp with time zone,
  refund_id character varying(255),
  refunded_at timestamp with time zone,
  user_id integer,
  CONSTRAINT billing_duplicate_subscriptions_pkey PRIMARY KEY (id),
  CONSTRAINT billing_duplicate_subscriptions_provider_subscription_id_key UNIQUE (provider_subscription_id)
);

ALTER TABLE billing_duplicate_subscriptions ADD CONSTRAINT billing_duplicate_subscriptions_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL;
ALTER TABLE billing_duplicate_subscriptions ADD CONSTRAINT billing_duplicate_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
