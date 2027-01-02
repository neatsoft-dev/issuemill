CREATE TABLE auth_sessions (
  id integer GENERATED ALWAYS AS IDENTITY NOT NULL,
  user_id integer NOT NULL,
  key_id integer NOT NULL,
  token_hash text NOT NULL,
  status smallint NOT NULL,
  second_factor smallint NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  device_name text DEFAULT ''::text NOT NULL,
  ip_hint text,
  last_used_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT auth_sessions_pkey PRIMARY KEY (id),
  CONSTRAINT auth_sessions_device_name_check CHECK ((length(device_name) <= 100)),
  CONSTRAINT auth_sessions_ip_hint_check CHECK ((length(ip_hint) <= 45)),
  CONSTRAINT auth_sessions_second_factor_check CHECK ((second_factor = ANY (ARRAY[1, 2, 3]))),
  CONSTRAINT auth_sessions_status_check CHECK ((status = ANY (ARRAY[1, 2, 3])))
);

CREATE INDEX auth_sessions_active_expires_at_idx ON auth_sessions USING btree (expires_at) WHERE status = 1;
CREATE INDEX auth_sessions_key_id_idx ON auth_sessions USING btree (key_id);
CREATE INDEX auth_sessions_user_id_idx ON auth_sessions USING btree (user_id);

ALTER TABLE auth_sessions ADD CONSTRAINT auth_sessions_key_fkey FOREIGN KEY (key_id, user_id) REFERENCES auth_keys(id, user_id) ON DELETE CASCADE;

CREATE TRIGGER auth_sessions_view_as_end AFTER UPDATE OF status ON auth_sessions FOR EACH ROW WHEN (old.status = 1 AND new.status <> 1) EXECUTE FUNCTION end_view_as_of_session();
CREATE TRIGGER auth_sessions_view_as_expiry BEFORE UPDATE OF expires_at ON auth_sessions FOR EACH ROW WHEN (new.expires_at > old.expires_at) EXECUTE FUNCTION keep_view_as_expiry();

-- Referenced by: view_as_sessions CONSTRAINT view_as_sessions_session_id_fkey FOREIGN KEY (session_id) REFERENCES auth_sessions(id) ON DELETE CASCADE
