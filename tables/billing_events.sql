CREATE TABLE billing_events (
  id character varying(255) NOT NULL,
  event_type smallint NOT NULL,
  received_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT billing_events_pkey PRIMARY KEY (id),
  CONSTRAINT billing_events_event_type_check CHECK (((event_type >= 1) AND (event_type <= 7)))
);
