CREATE TABLE engine_pause (
  id boolean DEFAULT true NOT NULL,
  reason text NOT NULL,
  updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
  until timestamp(3) with time zone,
  CONSTRAINT engine_pause_pkey PRIMARY KEY (id),
  CONSTRAINT engine_pause_id_check CHECK (id),
  CONSTRAINT engine_pause_reason_check CHECK ((reason <> ''::text))
);
