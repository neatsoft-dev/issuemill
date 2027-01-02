CREATE TABLE engine_push_state (
  id boolean DEFAULT true NOT NULL,
  enabled boolean NOT NULL,
  host text,
  topic text,
  live boolean NOT NULL,
  reason text,
  recorded_at timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_push_state_pkey PRIMARY KEY (id),
  CONSTRAINT engine_push_state_id_check CHECK (id),
  CONSTRAINT engine_push_state_shape CHECK (((enabled AND (host IS NOT NULL) AND (topic IS NOT NULL) AND (reason IS NULL)) OR ((NOT enabled) AND (host IS NULL) AND (topic IS NULL) AND (reason IS NOT NULL) AND (NOT live))))
);
