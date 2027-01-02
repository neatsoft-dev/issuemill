CREATE TABLE subscriber_send_failures (
  list_id text NOT NULL,
  issue text NOT NULL,
  mark text NOT NULL,
  kind text NOT NULL,
  attempt bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  CONSTRAINT subscriber_send_failures_pkey PRIMARY KEY (list_id, issue, mark),
  CONSTRAINT subscriber_send_failures_kind_check CHECK ((kind = ANY (ARRAY['permanent'::text, 'temporary'::text])))
);

ALTER TABLE subscriber_send_failures ADD CONSTRAINT subscriber_send_failures_list_id_issue_fkey FOREIGN KEY (list_id, issue) REFERENCES subscriber_sends(list_id, issue) ON DELETE CASCADE;
