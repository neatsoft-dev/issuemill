CREATE TABLE engine_quota_history (
  provider smallint NOT NULL,
  subscription text NOT NULL,
  pool text NOT NULL,
  first_at timestamp(3) with time zone NOT NULL,
  last_at timestamp(3) with time zone NOT NULL,
  percent double precision NOT NULL,
  resets_at timestamp(3) with time zone,
  source smallint NOT NULL,
  refill boolean DEFAULT false NOT NULL,
  tie_order integer DEFAULT 0 NOT NULL,
  quarter_ends timestamp(3) with time zone[],
  CONSTRAINT engine_quota_history_pkey PRIMARY KEY (provider, subscription, pool, first_at, tie_order),
  CONSTRAINT engine_quota_history_check CHECK ((last_at >= first_at)),
  CONSTRAINT engine_quota_history_percent_check CHECK (((percent >= (0)::double precision) AND (percent < 'Infinity'::double precision))),
  CONSTRAINT engine_quota_history_provider_check CHECK (((provider >= 1) AND (provider <= 3)))
);
