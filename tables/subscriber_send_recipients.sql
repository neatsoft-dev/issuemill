CREATE TABLE subscriber_send_recipients (
  list_id text NOT NULL,
  issue text NOT NULL,
  mark text NOT NULL,
  CONSTRAINT subscriber_send_recipients_pkey PRIMARY KEY (list_id, issue, mark)
);

ALTER TABLE subscriber_send_recipients ADD CONSTRAINT subscriber_send_recipients_list_id_issue_fkey FOREIGN KEY (list_id, issue) REFERENCES subscriber_sends(list_id, issue) ON DELETE CASCADE;
