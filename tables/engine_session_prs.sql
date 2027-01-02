CREATE TABLE engine_session_prs (
  session_id text NOT NULL,
  url text NOT NULL,
  repo text,
  number integer,
  at timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_session_prs_pkey PRIMARY KEY (session_id, url)
);

CREATE INDEX engine_session_prs_root_idx ON engine_session_prs USING btree (split_part(session_id, ':'::text, 1));
