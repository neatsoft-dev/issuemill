CREATE TABLE api_calls_daily (
  group_id uuid NOT NULL,
  day date NOT NULL,
  calls integer NOT NULL,
  CONSTRAINT api_calls_daily_pkey PRIMARY KEY (group_id, day)
);

ALTER TABLE api_calls_daily ADD CONSTRAINT api_calls_daily_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
