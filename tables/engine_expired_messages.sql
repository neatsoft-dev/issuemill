CREATE TABLE engine_expired_messages (
  uuid text NOT NULL,
  session_id text NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_expired_messages_pkey PRIMARY KEY (uuid)
);

CREATE INDEX engine_expired_messages_by_session ON engine_expired_messages USING btree (session_id, at);
