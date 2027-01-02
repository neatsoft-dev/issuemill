CREATE TABLE file_deletions (
  object_key character varying(200) NOT NULL,
  queued_at timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT file_deletions_pkey PRIMARY KEY (object_key)
);
