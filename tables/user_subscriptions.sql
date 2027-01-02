CREATE TABLE user_subscriptions (
  user_id integer NOT NULL,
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
  CONSTRAINT user_subscriptions_pkey PRIMARY KEY (user_id),
  CONSTRAINT user_subscriptions_billing_period_check CHECK ((billing_period = ANY (ARRAY[1, 2]))),
  CONSTRAINT user_subscriptions_past_due_since_check CHECK (((status = 3) = (past_due_since IS NOT NULL))),
  CONSTRAINT user_subscriptions_provider_event_rank_check CHECK (((provider_event_rank >= 1) AND (provider_event_rank <= 3))),
  CONSTRAINT user_subscriptions_status_check CHECK (((status >= 1) AND (status <= 6)))
);

ALTER TABLE user_subscriptions ADD CONSTRAINT user_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

COMMENT ON COLUMN user_subscriptions.status IS '1=trialing, 2=active, 3=past_due, 4=canceled, 5=incomplete, 6=paused';
COMMENT ON COLUMN user_subscriptions.billing_period IS '1=month, 2=year';
