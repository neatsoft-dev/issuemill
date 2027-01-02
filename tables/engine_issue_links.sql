CREATE TABLE engine_issue_links (
  from_issue text NOT NULL,
  to_issue text NOT NULL,
  kind text NOT NULL,
  open boolean,
  seen_at timestamp(3) with time zone NOT NULL,
  title text,
  CONSTRAINT engine_issue_links_pkey PRIMARY KEY (from_issue, to_issue, kind)
);
