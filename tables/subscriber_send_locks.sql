CREATE TABLE subscriber_send_locks (
  list_id text NOT NULL,
  issue text NOT NULL,
  owner text NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  CONSTRAINT subscriber_send_locks_pkey PRIMARY KEY (list_id, issue)
);
