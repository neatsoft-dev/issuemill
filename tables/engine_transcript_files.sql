CREATE TABLE engine_transcript_files (
  path text NOT NULL,
  session_id text NOT NULL,
  "offset" bigint NOT NULL,
  mtime_ms double precision NOT NULL,
  CONSTRAINT engine_transcript_files_pkey PRIMARY KEY (path)
);
