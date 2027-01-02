CREATE TABLE subscriber_issue_content (
  id uuid NOT NULL,
  list_id text NOT NULL,
  issue_id text NOT NULL,
  subject text NOT NULL,
  html text NOT NULL,
  text text NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  language text,
  CONSTRAINT subscriber_issue_content_pkey PRIMARY KEY (id),
  CONSTRAINT subscriber_issue_content_list_issue_unique UNIQUE (list_id, issue_id),
  CONSTRAINT subscriber_issue_content_language_check CHECK (((length(language) >= 2) AND (length(language) <= 35)))
);
