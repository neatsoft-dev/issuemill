CREATE TABLE view_as_sessions (
  session_id integer NOT NULL,
  user_id integer NOT NULL,
  operator_id integer NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT view_as_sessions_pkey PRIMARY KEY (session_id)
);

ALTER TABLE view_as_sessions ADD CONSTRAINT view_as_sessions_operator_id_fkey FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE view_as_sessions ADD CONSTRAINT view_as_sessions_session_id_fkey FOREIGN KEY (session_id) REFERENCES auth_sessions(id) ON DELETE CASCADE;
ALTER TABLE view_as_sessions ADD CONSTRAINT view_as_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

CREATE TRIGGER view_as_sessions_ended AFTER DELETE ON view_as_sessions FOR EACH ROW EXECUTE FUNCTION write_view_as_ended();
