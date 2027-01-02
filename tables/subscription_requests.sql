CREATE TABLE subscription_requests (
  id uuid NOT NULL,
  list_id text NOT NULL,
  email text NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  language text,
  CONSTRAINT subscription_requests_pkey PRIMARY KEY (id),
  CONSTRAINT subscription_requests_email_check CHECK (((length(email) >= 3) AND (length(email) <= 254))),
  CONSTRAINT subscription_requests_language_check CHECK (((length(language) >= 2) AND (length(language) <= 35)))
);

CREATE INDEX idx_subscription_requests_created ON subscription_requests USING btree (created_at);
