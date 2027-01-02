CREATE TABLE billing_purchases (
  id uuid NOT NULL,
  group_id uuid NOT NULL,
  checkout_id text NOT NULL,
  product_id text NOT NULL,
  quantity integer NOT NULL,
  customer_id text,
  payment_id text,
  amount bigint NOT NULL,
  currency text NOT NULL,
  decimals smallint NOT NULL,
  purchased_at timestamp with time zone NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT billing_purchases_pkey PRIMARY KEY (id),
  CONSTRAINT billing_purchases_checkout_id_key UNIQUE (checkout_id),
  CONSTRAINT billing_purchases_quantity_check CHECK ((quantity > 0))
);

CREATE INDEX idx_billing_purchases_group_id ON billing_purchases USING btree (group_id);

ALTER TABLE billing_purchases ADD CONSTRAINT billing_purchases_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
