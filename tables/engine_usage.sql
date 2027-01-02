CREATE TABLE engine_usage (
  session integer NOT NULL,
  weekly integer NOT NULL,
  read_at timestamp(3) with time zone NOT NULL,
  account text NOT NULL,
  session_resets_at timestamp(3) with time zone,
  weekly_resets_at timestamp(3) with time zone,
  weekly_read_at timestamp(3) with time zone,
  CONSTRAINT engine_usage_pkey PRIMARY KEY (account)
);
