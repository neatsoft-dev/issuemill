CREATE TABLE subscriber_unsubscribes (
  list_id text NOT NULL,
  mark text NOT NULL,
  unsubscribed_at timestamp with time zone NOT NULL,
  CONSTRAINT subscriber_unsubscribes_pkey PRIMARY KEY (list_id, mark)
);

CREATE INDEX idx_subscriber_unsubscribes_at ON subscriber_unsubscribes USING btree (list_id, unsubscribed_at);
