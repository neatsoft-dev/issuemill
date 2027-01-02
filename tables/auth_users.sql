CREATE TABLE auth_users (
  id integer GENERATED ALWAYS AS IDENTITY NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  deleted_at timestamp with time zone,
  CONSTRAINT auth_users_pkey PRIMARY KEY (id)
);

-- Referenced by: account_deletions CONSTRAINT account_deletions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: account_restorations CONSTRAINT account_restorations_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: auth_email_owners CONSTRAINT auth_email_owners_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: auth_keys CONSTRAINT auth_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: data_exports CONSTRAINT data_exports_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: email_changes CONSTRAINT email_changes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: email_code_failures CONSTRAINT email_code_failures_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: email_code_requests CONSTRAINT email_code_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: password_check_failures CONSTRAINT password_check_failures_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: sign_in_method_changes CONSTRAINT sign_in_method_changes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: starter_data_requests CONSTRAINT starter_data_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
-- Referenced by: users CONSTRAINT users_id_auth_users_fkey FOREIGN KEY (id) REFERENCES auth_users(id) ON DELETE CASCADE
