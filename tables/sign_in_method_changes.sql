CREATE TABLE sign_in_method_changes (
  id uuid NOT NULL,
  user_id integer NOT NULL,
  event_type smallint NOT NULL,
  method character varying(64) NOT NULL,
  changed_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT sign_in_method_changes_pkey PRIMARY KEY (id),
  CONSTRAINT sign_in_method_changes_event_type_check CHECK ((event_type = ANY (ARRAY[13, 14])))
);

CREATE INDEX idx_sign_in_method_changes_user_id ON sign_in_method_changes USING btree (user_id);

ALTER TABLE sign_in_method_changes ADD CONSTRAINT sign_in_method_changes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE;
