CREATE TABLE daily_digests (
  engine_date date NOT NULL,
  group_id uuid NOT NULL,
  window_start timestamp(3) with time zone NOT NULL,
  window_end timestamp(3) with time zone NOT NULL,
  generated_at timestamp(3) with time zone NOT NULL,
  record jsonb NOT NULL,
  CONSTRAINT daily_digests_pkey PRIMARY KEY (engine_date, group_id),
  CONSTRAINT daily_digests_check CHECK ((window_end > window_start))
);

CREATE INDEX daily_digests_by_group_date ON daily_digests USING btree (group_id, engine_date DESC);

ALTER TABLE daily_digests ADD CONSTRAINT daily_digests_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
