CREATE TABLE weekly_digests (
  user_id integer NOT NULL,
  id uuid NOT NULL,
  weekday smallint NOT NULL,
  hour smallint NOT NULL,
  time_zone character varying(64) NOT NULL,
  next_at timestamp(3) with time zone NOT NULL,
  window_from timestamp(3) with time zone NOT NULL,
  last_sent_at timestamp(3) with time zone,
  created_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT weekly_digests_pkey PRIMARY KEY (user_id),
  CONSTRAINT weekly_digests_id_key UNIQUE (id),
  CONSTRAINT weekly_digests_hour_check CHECK (((hour >= 0) AND (hour <= 23))),
  CONSTRAINT weekly_digests_weekday_check CHECK (((weekday >= 1) AND (weekday <= 7)))
);

CREATE INDEX idx_weekly_digests_next_at ON weekly_digests USING btree (next_at);

ALTER TABLE weekly_digests ADD CONSTRAINT weekly_digests_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
