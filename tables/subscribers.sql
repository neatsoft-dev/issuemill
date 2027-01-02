CREATE TABLE subscribers (
  list_id text NOT NULL,
  email text NOT NULL,
  key text NOT NULL,
  subscribed_at timestamp with time zone NOT NULL,
  language text,
  CONSTRAINT subscribers_pkey PRIMARY KEY (list_id, email),
  CONSTRAINT subscribers_list_key_unique UNIQUE (list_id, key),
  CONSTRAINT subscribers_language_check CHECK (((length(language) >= 2) AND (length(language) <= 35)))
);

CREATE INDEX idx_subscribers_list_subscribed ON subscribers USING btree (list_id, subscribed_at);
