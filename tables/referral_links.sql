CREATE TABLE referral_links (
  group_id uuid NOT NULL,
  code uuid NOT NULL,
  created_at timestamp with time zone NOT NULL,
  CONSTRAINT referral_links_pkey PRIMARY KEY (group_id),
  CONSTRAINT referral_links_code_key UNIQUE (code)
);

ALTER TABLE referral_links ADD CONSTRAINT referral_links_group_id_fkey FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE;
