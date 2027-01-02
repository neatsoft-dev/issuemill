CREATE TABLE issue_links (
  from_issue text NOT NULL,
  to_issue text NOT NULL,
  kind text NOT NULL,
  open boolean NOT NULL,
  title text,
  at timestamp(3) with time zone NOT NULL,
  CONSTRAINT issue_links_kind_check CHECK ((kind = ANY (ARRAY['blocked_by'::text, 'related'::text])))
);

CREATE UNIQUE INDEX issue_links_one_per_pair ON issue_links USING btree (lower(from_issue), lower(to_issue), kind);
