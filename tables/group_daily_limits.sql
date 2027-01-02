CREATE TABLE group_daily_limits (
  group_id uuid NOT NULL,
  usd integer NOT NULL,
  updated_by integer NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT group_daily_limits_pkey PRIMARY KEY (group_id),
  CONSTRAINT group_daily_limits_usd_check CHECK ((usd >= 0))
);

ALTER TABLE group_daily_limits ADD CONSTRAINT group_daily_limits_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
