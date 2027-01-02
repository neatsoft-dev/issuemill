CREATE TABLE dev_mail (
  id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  to_address text NOT NULL,
  subject text NOT NULL,
  text_body text NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT dev_mail_pkey PRIMARY KEY (id)
);

CREATE INDEX dev_mail_to_address_idx ON dev_mail USING btree (to_address, id);
