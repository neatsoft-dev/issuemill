CREATE TABLE auth_passkeys (
  key_id integer NOT NULL,
  user_id integer NOT NULL,
  public_key bytea NOT NULL,
  counter bigint DEFAULT 0 NOT NULL,
  transports text[] DEFAULT '{}'::text[] NOT NULL,
  backed_up boolean DEFAULT false NOT NULL,
  name text NOT NULL,
  last_used_at timestamp with time zone,
  backup_eligible boolean,
  CONSTRAINT auth_passkeys_pkey PRIMARY KEY (key_id),
  CONSTRAINT auth_passkeys_counter_check CHECK (((counter >= 0) AND (counter <= '4294967295'::bigint))),
  CONSTRAINT auth_passkeys_name_check CHECK (((length(name) >= 1) AND (length(name) <= 64))),
  CONSTRAINT auth_passkeys_public_key_check CHECK (((octet_length(public_key) >= 1) AND (octet_length(public_key) <= 2048)))
);

CREATE INDEX auth_passkeys_user_id_idx ON auth_passkeys USING btree (user_id);

ALTER TABLE auth_passkeys ADD CONSTRAINT auth_passkeys_key_fkey FOREIGN KEY (key_id, user_id) REFERENCES auth_keys(id, user_id) ON DELETE CASCADE;
