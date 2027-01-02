CREATE TABLE guest_switches (
  guest_user_id integer NOT NULL,
  target_user_id integer NOT NULL,
  target_key_id integer NOT NULL,
  method text NOT NULL,
  needs_password boolean NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT guest_switches_pkey PRIMARY KEY (guest_user_id),
  CONSTRAINT guest_switches_other_user_check CHECK ((target_user_id <> guest_user_id))
);

ALTER TABLE guest_switches ADD CONSTRAINT guest_switches_guest_user_id_fkey FOREIGN KEY (guest_user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE guest_switches ADD CONSTRAINT guest_switches_key_fkey FOREIGN KEY (target_key_id, target_user_id) REFERENCES auth_keys(id, user_id) ON DELETE CASCADE;
ALTER TABLE guest_switches ADD CONSTRAINT guest_switches_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE CASCADE;
