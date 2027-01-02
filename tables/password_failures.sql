CREATE TABLE password_failures (
  subject character(64) NOT NULL,
  failed_attempts integer DEFAULT 0 NOT NULL,
  locked_until timestamp with time zone,
  last_failure_at timestamp with time zone,
  CONSTRAINT password_failures_pkey PRIMARY KEY (subject),
  CONSTRAINT password_failures_failed_attempts_check CHECK ((failed_attempts >= 0))
);
