CREATE TABLE account_deletions (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  requested_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  delete_after timestamp with time zone NOT NULL,
  CONSTRAINT account_deletions_pkey PRIMARY KEY (id),
  CONSTRAINT account_deletions_user_id_key UNIQUE (user_id)
);

CREATE INDEX idx_account_deletions_delete_after ON account_deletions USING btree (delete_after);

ALTER TABLE account_deletions ADD CONSTRAINT account_deletions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE;
