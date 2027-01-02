CREATE TABLE billing_replaced_subscriptions (
  group_id uuid,
  user_id integer,
  provider_subscription_id character varying(255) CONSTRAINT billing_replaced_subscription_provider_subscription_id_not_null NOT NULL,
  CONSTRAINT billing_replaced_subscription_group_id_provider_subscriptio_key UNIQUE (group_id, provider_subscription_id),
  CONSTRAINT billing_replaced_subscription_user_id_provider_subscription_key UNIQUE (user_id, provider_subscription_id),
  CONSTRAINT billing_replaced_subscriptions_check CHECK ((num_nonnulls(group_id, user_id) = 1))
);

ALTER TABLE billing_replaced_subscriptions ADD CONSTRAINT billing_replaced_subscriptions_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE billing_replaced_subscriptions ADD CONSTRAINT billing_replaced_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
