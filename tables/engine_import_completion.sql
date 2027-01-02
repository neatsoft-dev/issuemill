CREATE TABLE engine_import_completion (
  id boolean DEFAULT true NOT NULL,
  completed_at timestamp(3) with time zone NOT NULL,
  CONSTRAINT engine_import_completion_pkey PRIMARY KEY (id),
  CONSTRAINT engine_import_completion_id_check CHECK (id)
);
