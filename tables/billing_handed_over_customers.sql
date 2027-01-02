CREATE TABLE billing_handed_over_customers (
  provider_customer_id character varying(255) NOT NULL,
  group_id uuid NOT NULL,
  previous_owner_user_id integer,
  handed_over_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  provider_subscription_id character varying(255),
  CONSTRAINT billing_handed_over_customers_pkey PRIMARY KEY (provider_customer_id)
);

ALTER TABLE billing_handed_over_customers ADD CONSTRAINT billing_handed_over_customers_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE billing_handed_over_customers ADD CONSTRAINT billing_handed_over_customers_previous_owner_user_id_fkey FOREIGN KEY (previous_owner_user_id) REFERENCES users(id) ON DELETE SET NULL;
