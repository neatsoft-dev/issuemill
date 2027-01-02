CREATE TABLE referral_credits (
  referral_id uuid NOT NULL,
  side smallint NOT NULL,
  customer_id character varying(255) NOT NULL,
  amount bigint NOT NULL,
  currency text NOT NULL,
  started_at timestamp with time zone NOT NULL,
  credited_at timestamp with time zone,
  failed_at timestamp with time zone,
  provider_credit_id character varying(255),
  CONSTRAINT referral_credits_pkey PRIMARY KEY (referral_id, side),
  CONSTRAINT referral_credits_amount_check CHECK ((amount > 0)),
  CONSTRAINT referral_credits_side_check CHECK ((side = ANY (ARRAY[1, 2])))
);

ALTER TABLE referral_credits ADD CONSTRAINT referral_credits_referral_id_fkey FOREIGN KEY (referral_id) REFERENCES referrals(id) ON DELETE CASCADE;
