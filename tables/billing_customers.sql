CREATE TABLE billing_customers (
  group_id uuid NOT NULL,
  provider_customer_id character varying(255) NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT billing_customers_pkey PRIMARY KEY (group_id)
);

CREATE UNIQUE INDEX idx_billing_customers_provider_customer_id ON billing_customers USING btree (provider_customer_id);

ALTER TABLE billing_customers ADD CONSTRAINT billing_customers_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
