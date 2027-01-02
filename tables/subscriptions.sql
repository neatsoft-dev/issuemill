CREATE TABLE subscriptions (
  group_id uuid NOT NULL,
  provider_subscription_id character varying(255) NOT NULL,
  plan_id character varying(64),
  status smallint NOT NULL,
  current_period_end timestamp with time zone,
  cancel_at_period_end boolean DEFAULT false NOT NULL,
  provider_event_at timestamp with time zone NOT NULL,
  provider_event_rank smallint NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  past_due_since timestamp with time zone,
  trial_end timestamp with time zone,
  quantity integer,
  ever_active boolean DEFAULT false NOT NULL,
  provider_customer_id character varying(255),
  billing_period smallint,
  active_since timestamp with time zone,
  canceled_at timestamp with time zone,
  founding boolean DEFAULT false NOT NULL,
  CONSTRAINT subscriptions_pkey PRIMARY KEY (group_id),
  CONSTRAINT subscriptions_billing_period_check CHECK ((billing_period = ANY (ARRAY[1, 2]))),
  CONSTRAINT subscriptions_past_due_since_check CHECK (((status = 3) = (past_due_since IS NOT NULL))),
  CONSTRAINT subscriptions_provider_event_rank_check CHECK (((provider_event_rank >= 1) AND (provider_event_rank <= 3))),
  CONSTRAINT subscriptions_status_check CHECK (((status >= 1) AND (status <= 6)))
);

CREATE INDEX idx_subscriptions_provider_subscription_id ON subscriptions USING btree (provider_subscription_id);

ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;

COMMENT ON COLUMN subscriptions.status IS '1=trialing, 2=active, 3=past_due, 4=canceled, 5=incomplete, 6=paused';
COMMENT ON COLUMN subscriptions.billing_period IS '1=month, 2=year';
