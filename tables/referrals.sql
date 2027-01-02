CREATE TABLE referrals (
  id uuid NOT NULL,
  referrer_group_id uuid NOT NULL,
  referred_group_id uuid NOT NULL,
  status smallint NOT NULL,
  status_reason text,
  created_at timestamp with time zone NOT NULL,
  first_paid_at timestamp with time zone,
  paid_customer_id character varying(255),
  CONSTRAINT referrals_pkey PRIMARY KEY (id),
  CONSTRAINT referrals_referred_group_id_key UNIQUE (referred_group_id),
  CONSTRAINT referrals_not_self_check CHECK ((referrer_group_id <> referred_group_id)),
  CONSTRAINT referrals_status_check CHECK ((status = ANY (ARRAY[1, 2, 3, 4])))
);

CREATE INDEX idx_referrals_referrer ON referrals USING btree (referrer_group_id, created_at);

ALTER TABLE referrals ADD CONSTRAINT referrals_referred_group_id_fkey FOREIGN KEY (referred_group_id) REFERENCES groups(id) ON DELETE CASCADE;
ALTER TABLE referrals ADD CONSTRAINT referrals_referrer_group_id_fkey FOREIGN KEY (referrer_group_id) REFERENCES groups(id) ON DELETE CASCADE;

-- Referenced by: referral_credits CONSTRAINT referral_credits_referral_id_fkey FOREIGN KEY (referral_id) REFERENCES referrals(id) ON DELETE CASCADE
