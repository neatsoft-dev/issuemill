CREATE TABLE sign_up_code_requests (
  id uuid NOT NULL,
  sign_up_id uuid NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT sign_up_code_requests_pkey PRIMARY KEY (id)
);

CREATE INDEX sign_up_code_requests_sign_up_id_idx ON sign_up_code_requests USING btree (sign_up_id);

ALTER TABLE sign_up_code_requests ADD CONSTRAINT sign_up_code_requests_sign_up_id_fkey FOREIGN KEY (sign_up_id) REFERENCES sign_up_requests(id) ON DELETE CASCADE;
