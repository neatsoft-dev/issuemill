CREATE TABLE sign_up_requests (
  id uuid NOT NULL,
  email text NOT NULL,
  secret text NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  guest_user_id integer,
  language text,
  CONSTRAINT sign_up_requests_pkey PRIMARY KEY (id),
  CONSTRAINT sign_up_requests_email_check CHECK (((length(email) >= 3) AND (length(email) <= 254))),
  CONSTRAINT sign_up_requests_language_check CHECK (((length(language) >= 2) AND (length(language) <= 35)))
);

CREATE INDEX sign_up_requests_expires_at_idx ON sign_up_requests USING btree (expires_at);

ALTER TABLE sign_up_requests ADD CONSTRAINT sign_up_requests_guest_user_id_fkey FOREIGN KEY (guest_user_id) REFERENCES users(id) ON DELETE CASCADE;

-- Referenced by: sign_up_code_requests CONSTRAINT sign_up_code_requests_sign_up_id_fkey FOREIGN KEY (sign_up_id) REFERENCES sign_up_requests(id) ON DELETE CASCADE
