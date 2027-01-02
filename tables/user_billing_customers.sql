CREATE TABLE user_billing_customers (
  user_id integer NOT NULL,
  provider_customer_id character varying(255) NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT user_billing_customers_pkey PRIMARY KEY (user_id)
);

CREATE UNIQUE INDEX idx_user_billing_customers_provider_customer_id ON user_billing_customers USING btree (provider_customer_id);

ALTER TABLE user_billing_customers ADD CONSTRAINT user_billing_customers_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
