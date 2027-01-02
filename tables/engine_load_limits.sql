CREATE TABLE engine_load_limits (
  id boolean DEFAULT true NOT NULL,
  pressure integer NOT NULL,
  updated_by integer,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT engine_load_limits_pkey PRIMARY KEY (id),
  CONSTRAINT engine_load_limits_id_check CHECK (id),
  CONSTRAINT engine_load_limits_pressure_check CHECK (((pressure >= 0) AND (pressure <= 100)))
);
