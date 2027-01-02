CREATE TABLE password_reset_requests (
  id uuid NOT NULL,
  email text NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  by_operator boolean DEFAULT false NOT NULL,
  CONSTRAINT password_reset_requests_pkey PRIMARY KEY (id),
  CONSTRAINT password_reset_requests_email_check CHECK (((length(email) >= 3) AND (length(email) <= 254)))
);
