CREATE TABLE email_code_failures (
  user_id integer NOT NULL,
  failed_attempts integer DEFAULT 0 NOT NULL,
  locked_until timestamp with time zone,
  last_failure_at timestamp with time zone,
  CONSTRAINT email_code_failures_pkey PRIMARY KEY (user_id),
  CONSTRAINT email_code_failures_failed_attempts_check CHECK ((failed_attempts >= 0))
);

ALTER TABLE email_code_failures ADD CONSTRAINT email_code_failures_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE;
