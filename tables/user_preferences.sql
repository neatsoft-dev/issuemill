CREATE TABLE user_preferences (
  user_id integer NOT NULL,
  value jsonb DEFAULT '{}'::jsonb NOT NULL,
  version integer DEFAULT 0 NOT NULL,
  first_time_zone character varying(64),
  first_locale character varying(64),
  updated_at timestamp(3) with time zone,
  CONSTRAINT user_preferences_pkey PRIMARY KEY (user_id),
  CONSTRAINT user_preferences_version_check CHECK ((version >= 0))
);

ALTER TABLE user_preferences ADD CONSTRAINT user_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
