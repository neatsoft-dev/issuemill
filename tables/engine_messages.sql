CREATE TABLE engine_messages (
  uuid text NOT NULL,
  session_id text NOT NULL,
  at timestamp(3) with time zone NOT NULL,
  role text NOT NULL,
  message_id text,
  model text,
  text text,
  CONSTRAINT engine_messages_pkey PRIMARY KEY (uuid)
);

CREATE INDEX engine_messages_by_session ON engine_messages USING btree (session_id, at);
