CREATE TABLE sign_in_code_requests (
  id uuid NOT NULL,
  email text NOT NULL,
  next text,
  requested_by_user_id integer,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  language text,
  expires_at timestamp with time zone NOT NULL,
  CONSTRAINT sign_in_code_requests_pkey PRIMARY KEY (id),
  CONSTRAINT sign_in_code_requests_email_check CHECK (((length(email) >= 3) AND (length(email) <= 254))),
  CONSTRAINT sign_in_code_requests_language_check CHECK (((length(language) >= 2) AND (length(language) <= 35))),
  CONSTRAINT sign_in_code_requests_next_check CHECK (((length(next) >= 1) AND (length(next) <= 2048)))
);

CREATE INDEX idx_sign_in_code_requests_email ON sign_in_code_requests USING btree (email);

ALTER TABLE sign_in_code_requests ADD CONSTRAINT sign_in_code_requests_requested_by_user_id_fkey FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE CASCADE;
