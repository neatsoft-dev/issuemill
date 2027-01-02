CREATE TABLE engine_time_zone (
  id boolean DEFAULT true NOT NULL,
  zone text NOT NULL,
  CONSTRAINT engine_time_zone_pkey PRIMARY KEY (id),
  CONSTRAINT engine_time_zone_id_check CHECK (id)
);
