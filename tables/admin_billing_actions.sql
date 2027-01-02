CREATE TABLE admin_billing_actions (
  idempotency_key uuid NOT NULL,
  action character varying(32) NOT NULL,
  group_id uuid NOT NULL,
  operator_id integer NOT NULL,
  until timestamp with time zone,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  audited_at timestamp with time zone,
  claim_token uuid,
  claimed_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT admin_billing_actions_pkey PRIMARY KEY (idempotency_key)
);
