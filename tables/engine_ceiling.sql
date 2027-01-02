CREATE TABLE engine_ceiling (
  id boolean DEFAULT true NOT NULL,
  max_leads integer NOT NULL,
  updated_by integer,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT engine_ceiling_pkey PRIMARY KEY (id),
  CONSTRAINT engine_ceiling_id_check CHECK (id),
  CONSTRAINT engine_ceiling_max_leads_check CHECK (((max_leads >= 0) AND (max_leads <= 99)))
);
