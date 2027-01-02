CREATE TABLE billing_refunds (
  payment_id text NOT NULL,
  refunded_at timestamp with time zone NOT NULL,
  CONSTRAINT billing_refunds_pkey PRIMARY KEY (payment_id)
);
