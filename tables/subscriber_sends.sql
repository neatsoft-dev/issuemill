CREATE TABLE subscriber_sends (
  list_id text NOT NULL,
  issue text NOT NULL,
  subject text NOT NULL,
  started_at timestamp with time zone NOT NULL,
  audience text[],
  recipients text[],
  sent integer,
  failed integer,
  completed_at timestamp with time zone,
  CONSTRAINT subscriber_sends_pkey PRIMARY KEY (list_id, issue)
);

-- Referenced by: subscriber_send_failures CONSTRAINT subscriber_send_failures_list_id_issue_fkey FOREIGN KEY (list_id, issue) REFERENCES subscriber_sends(list_id, issue) ON DELETE CASCADE
-- Referenced by: subscriber_send_recipients CONSTRAINT subscriber_send_recipients_list_id_issue_fkey FOREIGN KEY (list_id, issue) REFERENCES subscriber_sends(list_id, issue) ON DELETE CASCADE
