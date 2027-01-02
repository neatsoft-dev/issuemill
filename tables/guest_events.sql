CREATE TABLE guest_events (
  id uuid NOT NULL,
  kind smallint NOT NULL,
  created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT guest_events_pkey PRIMARY KEY (id),
  CONSTRAINT guest_events_kind_check CHECK (((kind >= 1) AND (kind <= 3)))
);

CREATE INDEX idx_guest_events_kind_created_at ON guest_events USING btree (kind, created_at);
