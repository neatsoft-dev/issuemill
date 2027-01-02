CREATE TABLE import_records (
  import_id uuid NOT NULL,
  record_id uuid NOT NULL,
  CONSTRAINT import_records_pkey PRIMARY KEY (import_id, record_id)
);

ALTER TABLE import_records ADD CONSTRAINT import_records_import_id_fkey FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE;
