CREATE TABLE account_restorations (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  restored_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT account_restorations_pkey PRIMARY KEY (id)
);

CREATE INDEX idx_account_restorations_user_id ON account_restorations USING btree (user_id);

ALTER TABLE account_restorations ADD CONSTRAINT account_restorations_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE;
