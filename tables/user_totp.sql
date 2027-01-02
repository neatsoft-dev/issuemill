CREATE TABLE user_totp (
  user_id integer NOT NULL,
  secret text NOT NULL,
  confirmed_at timestamp with time zone,
  last_accepted_step integer,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  failed_attempts integer DEFAULT 0 NOT NULL,
  locked_until timestamp with time zone,
  last_failure_at timestamp with time zone,
  CONSTRAINT user_totp_pkey PRIMARY KEY (user_id),
  CONSTRAINT user_totp_failed_attempts_check CHECK ((failed_attempts >= 0)),
  CONSTRAINT user_totp_last_accepted_step_check CHECK ((last_accepted_step >= 0)),
  CONSTRAINT user_totp_secret_check CHECK (((length(secret) >= 1) AND (length(secret) <= 256)))
);

ALTER TABLE user_totp ADD CONSTRAINT user_totp_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
