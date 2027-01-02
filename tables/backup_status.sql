CREATE TABLE backup_status (
  target character varying(32) NOT NULL,
  succeeded_at timestamp with time zone NOT NULL,
  CONSTRAINT backup_status_pkey PRIMARY KEY (target)
);
